const axios = require('axios');
const crypto = require('crypto');
const { totp } = require('otplib');
const { RateLimiter } = require('limiter');
const BrokerBase = require('./base');
const logger = require('../logger');
require('dotenv').config();

// Helper for base64 encoding
const getEncodedString = (string) => Buffer.from(string).toString('base64');

class FyersBroker extends BrokerBase {
  constructor(
    symbols = ["NSE:SBIN-EQ", "NSE:ADANIENT-EQ"],
    data_type = "SymbolUpdate",
    data_handler = null
  ) {
    super(); // Calls BrokerBase constructor
    logger.info("Initializing FyersBroker...");

    this.symbols = symbols;
    this.dataType = data_type;
    this.dataHandler = data_handler;
    this.ws = null;

    // These will be set after authentication
    this.fyersModel = null;
    this.authResponseData = null;

    // We will call authenticate separately

    // Rate limiters: 10 calls/sec, 200 calls/min
    this.secondLimiter = new RateLimiter({ tokensPerInterval: 10, interval: 'second' });
    this.minuteLimiter = new RateLimiter({ tokensPerInterval: 200, interval: 'minute' });
  }

  /**
   * Authenticate with FYERS API using TOTP.
   * This is a complex multi-step process.
   * @returns {Promise<{accessToken: string, responseData: object}>}
   */
  async authenticate() {
    try {
      const fy_id = this.env.BROKER_ID;
      const totp_key = this.env.BROKER_TOTP_KEY;
      const pin = this.env.BROKER_TOTP_PIN;
      const client_id = this.env.BROKER_API_KEY;
      const secret_key = this.env.BROKER_API_SECRET;
      const redirect_uri = this.env.BROKER_TOTP_REDIDRECT_URI;

      // Step 1: Send login OTP
      logger.debug("Fyers Auth Step 1: Sending Login OTP...");
      const otpResponse = await axios.post("https://api-t2.fyers.in/vagator/v2/send_login_otp_v2", {
        fy_id: getEncodedString(fy_id),
        app_id: "2",
      });
      const { request_key } = otpResponse.data;
      logger.debug("Fyers Auth Step 1: Success.");

      // Delay if close to end of 30s TOTP window
      if (new Date().getSeconds() % 30 > 27) {
        await new Promise(resolve => setTimeout(resolve, 5000));
      }

      // Step 2: Verify OTP
      logger.debug("Fyers Auth Step 2: Verifying TOTP...");
      const verifyOtpResponse = await axios.post("https://api-t2.fyers.in/vagator/v2/verify_otp", {
        request_key: request_key,
        otp: totp.generate(totp_key),
      });
      const { request_key: request_key2 } = verifyOtpResponse.data;
      logger.debug("Fyers Auth Step 2: Success.");

      // Step 3: Verify PIN
      logger.debug("Fyers Auth Step 3: Verifying PIN...");
      const session = axios.create();
      const verifyPinResponse = await session.post("https://api-t2.fyers.in/vagator/v2/verify_pin_v2", {
        request_key: request_key2,
        identity_type: "pin",
        identifier: getEncodedString(pin),
      });
      const accessTokenFromPin = verifyPinResponse.data.data.access_token;
      session.defaults.headers.common['Authorization'] = `Bearer ${accessTokenFromPin}`;
      logger.debug("Fyers Auth Step 3: Success.");

      // Step 4: Get auth code
      logger.debug("Fyers Auth Step 4: Getting auth code...");
      const authCodeResponse = await session.post("https://api-t1.fyers.in/api/v3/token", {
        fyers_id: fy_id,
        app_id: client_id.slice(0, -4),
        redirect_uri: redirect_uri,
        appType: "100",
        code_challenge: "",
        state: "None",
        scope: "",
        nonce: "",
        response_type: "code",
        create_cookie: true,
      });
      const authCodeUrl = new URL(authCodeResponse.data.Url);
      const auth_code = authCodeUrl.searchParams.get('auth_code');
      logger.debug("Fyers Auth Step 4: Success.");

      // Step 5: Exchange auth code for final access token
      logger.debug("Fyers Auth Step 5: Validating auth code...");
      const appIdHash = crypto.createHash('sha256').update(`${client_id}:${secret_key}`).digest('hex');
      const validateResponse = await session.post('https://api-t1.fyers.in/api/v3/validate-authcode', {
        grant_type: 'authorization_code',
        appIdHash: appIdHash,
        code: auth_code,
      });

      if (validateResponse.data.s !== 'ok') {
        throw new Error(`Failed to validate auth code: ${validateResponse.data.message}`);
      }

      const finalAccessToken = validateResponse.data.access_token;
      this.accessToken = finalAccessToken;
      this.authenticated = true;
      this.authResponseData = validateResponse.data;

      logger.info("Fyers authentication successful.");

      // Now that we are authenticated, we can set up the fyersModel equivalent
      // For now, it's just an axios instance with the right headers.
      this.fyersModel = axios.create({
          baseURL: 'https://api-t1.fyers.in/api/v3/',
          headers: {
              'Authorization': `${client_id}:${this.accessToken}`,
              'Content-Type': 'application/json'
          }
      });

      return { accessToken: this.accessToken, responseData: this.authResponseData };

    } catch (error) {
      const errorMessage = error.response ? JSON.stringify(error.response.data) : error.message;
      logger.error(`Fyers authentication failed: ${errorMessage}`);
      this.authenticated = false;
      throw new Error(`Fyers authentication failed: ${errorMessage}`);
    }
  }

  // REST-based data retrieval methods

  /**
   * Retrieve current quotes via REST.
   * @param {object} data - Parameters for quote data. e.g. { symbols: "NSE:SBIN-EQ,NSE:RELIANCE-EQ" }
   * @returns {Promise<object>} Quotes data response.
   */
  async _rateLimitedRequest(requestFunction) {
      await this.secondLimiter.removeTokens(1);
      await this.minuteLimiter.removeTokens(1);
      return requestFunction();
  }

  async getQuotes(data) {
    if (!this.authenticated) throw new Error("Broker not authenticated.");
    try {
        const response = await this._rateLimitedRequest(() => this.fyersModel.get('quotes', { params: data }));
        return response.data;
    } catch(error) {
        logger.error(`Error fetching quotes: ${error.message}`);
        throw error;
    }
  }

  /**
   * Retrieve historical data via REST, handling API limitations by breaking requests into
   * smaller chunks based on resolution.
   * @param {object} params - Parameters for history.
   * @returns {Promise<object>} Combined historical data.
   */
    async getHistory({ symbol, resolution, start_date, end_date, oi_flag = false }) {
        if (!this.authenticated) throw new Error("Broker not authenticated.");

        const formattedSymbol = symbol.startsWith("NSE:") ? symbol : `NSE:${symbol}-EQ`;
        const startDt = new Date(start_date);
        const endDt = new Date(end_date);

        let max_days;
        if (["D", "1D"].includes(resolution)) {
            max_days = 366;
        } else if (["5S", "10S", "15S", "30S", "45S"].includes(resolution)) {
            max_days = 30;
        } else {
            max_days = 100;
        }

        const allCandles = [];
        let currentStart = startDt;

        while (currentStart <= endDt) {
            const currentEnd = new Date(Math.min(endDt, currentStart.getTime() + (max_days - 1) * 86400000));

            const formatDate = (date) => date.toISOString().split('T')[0];
            const chunkStart = formatDate(currentStart);
            const chunkEnd = formatDate(currentEnd);

            logger.info(`Fetching ${formattedSymbol} data from ${chunkStart} to ${chunkEnd} with resolution ${resolution}`);

            const params = {
                symbol: formattedSymbol,
                resolution,
                date_format: "1",
                range_from: chunkStart,
                range_to: chunkEnd,
                cont_flag: "1",
                oi_flag: oi_flag ? "1" : "0"
            };

            try {
                const response = await this._rateLimitedRequest(() => this.fyersModel.get('history', { params }));
                if (response.data.candles && response.data.candles.length > 0) {
                    allCandles.push(...response.data.candles);
                }
                // The limiter handles delays, so the manual sleep can be removed.
                // await new Promise(resolve => setTimeout(resolve, 500));
            } catch(error) {
                logger.error(`Error fetching history chunk for ${formattedSymbol}: ${error.message}`);
            }

            currentStart = new Date(currentEnd.getTime() + 86400000); // Next day
        }

        return { s: allCandles.length > 0 ? "ok" : "no_data", candles: allCandles };
    }

    // WebSocket-based live data methods
    connectWebsocket() {
        if (!this.accessToken) {
            logger.error("Cannot connect to WebSocket without an access token.");
            return;
        }

        const token = `${this.env.BROKER_API_KEY}:${this.accessToken}`;
        const url = `wss://api.fyers.in/socket/v2/dataSocket?access_token=${token}&log_path=${this.log_path || ''}`;

        this.ws = new (require('ws'))(url);

        this.ws.on('open', () => this._onWsOpen());
        this.ws.on('message', (data) => this._onWsMessage(JSON.parse(data)));
        this.ws.on('close', () => this._onWsClose());
        this.ws.on('error', (error) => this._onWsError(error));
    }

    _onWsOpen() {
        logger.info("WebSocket connection opened. Subscribing to symbols.");
        this.ws.send(JSON.stringify({
            T: "SUB_LITE",
            Tval: this.symbols,
            type: this.dataType
        }));
    }

    _onWsMessage(message) {
        logger.debug('WS Message:', message);
        if (this.dataHandler && typeof this.dataHandler.dispatch === 'function') {
            this.dataHandler.dispatch(message);
        } else if (this.dataHandler && typeof this.dataHandler.put === 'function') { // For queue-like objects
            this.dataHandler.put(message);
        }
    }

    _onWsClose() {
        logger.info("WebSocket connection closed.");
    }

    _onWsError(error) {
        logger.error("WebSocket error:", error);
    }
    // Note: Some less common methods from the original Python script,
    // such as get_margin, get_span_margin, and the benchmarking tools,
    // have not been ported to this JavaScript version to focus on the core
    // functionality required by the Survivor strategy.
}

module.exports = FyersBroker;
