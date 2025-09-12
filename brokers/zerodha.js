const axios = require('axios');
const { totp } = require('otplib');
const crypto = require('crypto');
const BrokerBase = require('./base');
const logger = require('../logger');
const WebSocket = require('ws');
const EventEmitter = require('events');
require('dotenv').config();

class ZerodhaBroker extends BrokerBase {
  constructor(without_totp = false) {
    super();
    logger.info("Initializing ZerodhaBroker...");
    this.without_totp = without_totp; // Note: only non-totp flow is supported in this JS version for now
    this.kite = null;
    this.kite_ws = null;
    this.symbols = [];
    this.instrumentTokens = [];
  }

  async authenticate() {
    const api_key = this.env.BROKER_API_KEY;
    const api_secret = this.env.BROKER_API_SECRET;
    const user_id = this.env.BROKER_ID;
    const password = this.env.BROKER_PASSWORD;
    const totp_secret = this.env.BROKER_TOTP_KEY;

    if (this.without_totp) {
        logger.error("Interactive login (without TOTP) is not supported in this automated script.");
        throw new Error("Interactive login not supported.");
    }

    if (!api_key || !api_secret || !user_id || !password || !totp_secret) {
        throw new Error("Missing one or more required environment variables for Zerodha auth.");
    }

    try {
        const session = axios.create({
            headers: { 'X-Kite-Version': '3' }
        });

        // Step 1: Login
        logger.debug("Zerodha Auth Step 1: Logging in...");
        const loginResponse = await session.post("https://kite.zerodha.com/api/login", `user_id=${user_id}&password=${password}`);
        const request_id = loginResponse.data.data.request_id;
        logger.debug("Zerodha Auth Step 1: Success.");

        // Step 2: 2FA with TOTP
        logger.debug("Zerodha Auth Step 2: Performing 2FA...");
        const twofaResponse = await session.post("https://kite.zerodha.com/api/twofa", `user_id=${user_id}&request_id=${request_id}&twofa_value=${totp.generate(totp_secret)}`);

        // After 2FA, axios session has the required cookies.
        // The python version now does a redirect dance to get a request_token.
        // Let's try to replicate that.
        logger.debug("Zerodha Auth Step 3: Fetching request_token...");
        const connectResponse = await session.get(`https://kite.trade/connect/login?api_key=${api_key}&v=3`);

        // The response URL after redirects will contain the request_token
        const redirectUrl = connectResponse.request.res.responseUrl;
        if (!redirectUrl || !redirectUrl.includes('request_token=')) {
            throw new Error("Failed to get request_token from redirect URL.");
        }
        const request_token = new URL(redirectUrl).searchParams.get('request_token');
        logger.debug("Zerodha Auth Step 3: Success.");

        // Step 4: Generate session
        logger.debug("Zerodha Auth Step 4: Generating session...");
        const checksum = crypto.createHash('sha256').update(api_key + request_token + api_secret).digest('hex');
        const sessionResponse = await session.post("https://api.kite.trade/session/token", `api_key=${api_key}&request_token=${request_token}&checksum=${checksum}`);

        this.accessToken = sessionResponse.data.data.access_token;
        this.authenticated = true;

        // Setup authenticated axios instance for future API calls
        this.kite = axios.create({
            baseURL: 'https://api.kite.trade',
            headers: {
                'X-Kite-Version': '3',
                'Authorization': `token ${api_key}:${this.accessToken}`
            }
        });

        logger.info("Zerodha authentication successful.");
        return this.kite;

    } catch (error) {
        const errorMessage = error.response ? JSON.stringify(error.response.data) : error.message;
        logger.error(`Zerodha authentication failed: ${errorMessage}`);
        this.authenticated = false;
        throw new Error(`Zerodha authentication failed: ${errorMessage}`);
    }
  }

  async getOrders() {
      if (!this.authenticated) throw new Error("Broker not authenticated.");
      const response = await this.kite.get('/orders');
      return response.data.data;
  }

  async getQuote(symbol, exchange) {
      if (!this.authenticated) throw new Error("Broker not authenticated.");
      const instrument = exchange ? `${exchange}:${symbol}` : symbol;
      const response = await this.kite.get(`/quote`, { params: { i: instrument } });
      return response.data.data;
  }

  async getPositions() {
      if (!this.authenticated) throw new Error("Broker not authenticated.");
      const response = await this.kite.get('/portfolio/positions');
      return response.data.data;
  }

  async downloadInstruments() {
      if (!this.authenticated) throw new Error("Broker not authenticated.");
      const response = await this.kite.get('/instruments');
      this.instruments = response.data.data;
      logger.info(`Downloaded ${this.instruments.length} instruments.`);
      return this.instruments;
  }

  async placeOrder(opts) {
      if (!this.authenticated) throw new Error("Broker not authenticated.");
      const params = new URLSearchParams();
      params.append('tradingsymbol', opts.symbol);
      params.append('exchange', opts.exchange);
      params.append('transaction_type', opts.transaction_type);
      params.append('order_type', opts.order_type);
      params.append('quantity', opts.quantity);
      params.append('product', opts.product);
      params.append('variety', opts.variety);
      if (opts.price) {
        params.append('price', opts.price);
      }
      if (opts.tag) {
          params.append('tag', opts.tag);
      }

      try {
          const response = await this.kite.post('/orders/regular', params);
          return response.data.data.order_id;
      } catch (error) {
          const errorMessage = error.response ? JSON.stringify(error.response.data) : error.message;
          logger.error(`Zerodha order placement failed: ${errorMessage}`);
          return null;
      }
  }

  connectWebsocket() {
    if (!this.authenticated) throw new Error("Broker not authenticated.");
    const api_key = this.env.BROKER_API_KEY;
    this.kite_ws = new KiteTicker({
        api_key,
        access_token: this.accessToken
    });

    this.kite_ws.connect();
    this.kite_ws.on('ticks', (ticks) => {
        logger.info("Ticks:", ticks);
    });
    this.kite_ws.on('connect', () => {
        logger.info("Kite Ticker connected. Subscribing to symbols.");
        this.kite_ws.subscribe(this.instrumentTokens);
        this.kite_ws.setMode(this.kite_ws.MODES.full, this.instrumentTokens);
    });
    this.kite_ws.on('error', (err) => {
        logger.error("Kite Ticker error:", err);
    });
  }

  setSubscribeSymbols(symbols) {
      if (!this.instruments) {
          throw new Error("Instruments not downloaded. Call downloadInstruments() first.");
      }
      this.symbols = symbols;
      this.instrumentTokens = this.instruments
        .filter(inst => symbols.includes(inst.tradingsymbol))
        .map(inst => inst.instrument_token);
  }
}


// A basic implementation of the Kite Ticker WebSocket client
class KiteTicker extends EventEmitter {
    constructor({ api_key, access_token }) {
        super();
        this.apiKey = api_key;
        this.accessToken = access_token;
        this.ws = null;
        this.hbInterval = null;
        this.MODES = {
            ltp: "ltp",
            quote: "quote",
            full: "full"
        };
    }

    connect() {
        const url = `wss://ws.kite.trade?api_key=${this.apiKey}&access_token=${this.accessToken}`;
        this.ws = new WebSocket(url);

        this.ws.on('open', () => this.onOpen());
        this.ws.on('message', (data) => this.onMessage(data));
        this.ws.on('close', (code, reason) => this.onClose(code, reason));
        this.ws.on('error', (err) => this.onError(err));
    }

    onOpen() {
        this.emit('connect');
        this.hbInterval = setInterval(() => this.sendHeartbeat(), 25000);
    }

    onMessage(data) {
        if (data instanceof Buffer) {
            const ticks = this.parseBinary(data);
            this.emit('ticks', ticks);
        }
    }

    onClose(code, reason) {
        clearInterval(this.hbInterval);
        this.emit('close', code, reason);
    }

    onError(err) {
        this.emit('error', err);
    }

    sendHeartbeat() {
        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.ping();
        }
    }

    subscribe(instrumentTokens) {
        this.send({ a: 'subscribe', v: instrumentTokens });
    }

    unsubscribe(instrumentTokens) {
        this.send({ a: 'unsubscribe', v: instrumentTokens });
    }

    setMode(mode, instrumentTokens) {
        this.send({ a: 'mode', v: [mode, instrumentTokens] });
    }

    send(message) {
        if (this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(message));
        }
    }

    parseBinary(buffer) {
        const packets = [];
        const numPackets = buffer.readUInt16BE(0);
        let offset = 2;

        for (let i = 0; i < numPackets; i++) {
            const packetLength = buffer.readUInt16BE(offset);
            offset += 2;
            const packet = buffer.slice(offset, offset + packetLength);

            if (packet.length > 0) {
                packets.push(this.parsePacket(packet));
            }
            offset += packetLength;
        }
        return packets.flat();
    }

    parsePacket(packet) {
        const instrument_token = packet.readUInt32BE(0);
        let tick = { instrument_token };

        // LTP Packet (8 bytes)
        if (packet.length === 8) {
            tick.last_price = packet.readUInt32BE(4) / 100;
            return [tick];
        }

        // Index Packet (32 bytes) or Quote Packet (44 bytes) or Full Packet (184 bytes)
        if (packet.length >= 28) { // Common fields for Index and Quote
            tick.last_price = packet.readUInt32BE(4) / 100;
            tick.high_price = packet.readUInt32BE(8) / 100;
            tick.low_price = packet.readUInt32BE(12) / 100;
            tick.open_price = packet.readUInt32BE(16) / 100;
            tick.close_price = packet.readUInt32BE(20) / 100;
            tick.change = packet.readInt32BE(24); // Note: Signed Int for change
        }

        if (packet.length >= 44) { // Quote mode fields
            tick.last_traded_quantity = packet.readUInt32BE(8);
            tick.average_traded_price = packet.readUInt32BE(12) / 100;
            tick.volume_traded = packet.readUInt32BE(16);
            tick.total_buy_quantity = packet.readUInt32BE(20);
            tick.total_sell_quantity = packet.readUInt32BE(24);
            tick.open_price = packet.readUInt32BE(28) / 100;
            tick.high_price = packet.readUInt32BE(32) / 100;
            tick.low_price = packet.readUInt32BE(36) / 100;
            tick.close_price = packet.readUInt32BE(40) / 100;
        }

        if (packet.length >= 184) { // Full mode fields
            tick.last_traded_timestamp = new Date(packet.readUInt32BE(44) * 1000);
            tick.oi = packet.readUInt32BE(48);
            tick.oi_day_high = packet.readUInt32BE(52);
            tick.oi_day_low = packet.readUInt32BE(56);
            tick.exchange_timestamp = new Date(packet.readUInt32BE(60) * 1000);
            // Market depth would be parsed here if needed
        }

        return [tick];
    }
    // Note: Some methods from the original Python script, such as place_gtt_order,
    // have not been ported to this JavaScript version to focus on the core
    // functionality required by the Survivor strategy.
}

module.exports = ZerodhaBroker;
