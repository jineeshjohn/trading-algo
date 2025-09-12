const logger = require('../logger');

class SurvivorStrategy {
    constructor(broker, config, orderManager) {
        this.broker = broker;
        this.config = config;
        this.orderManager = orderManager;
        this.instruments = [];
        this.strikeDifference = null;

        // Assign config values to instance properties
        for (const [key, value] of Object.entries(config)) {
            this[`strat_var_${key}`] = value;
        }
        this.symbol_initials = this.strat_var_symbol_initials;
    }

    async initialize() {
        const instruments = await this.broker.downloadInstruments();
        this.instruments = instruments.filter(inst => inst.tradingsymbol.startsWith(this.symbol_initials));

        if (this.instruments.length === 0) {
            throw new Error(`No instruments found for ${this.symbol_initials}`);
        }

        this.strikeDifference = this._getStrikeDifference();
        logger.info(`Strike difference for ${this.symbol_initials} is ${this.strikeDifference}`);

        await this._initializeState();
    }

    async _niftyQuote() {
        const symbol_code = "NSE:NIFTY 50";
        return this.broker.getQuote(symbol_code);
    }

    async _initializeState() {
        this.pe_reset_gap_flag = 0;
        this.ce_reset_gap_flag = 0;

        const currentQuote = await this._niftyQuote();
        const ltp = currentQuote[this.strat_var_index_symbol].last_price;

        this.nifty_pe_last_value = this.strat_var_pe_start_point === 0 ? ltp : this.strat_var_pe_start_point;
        this.nifty_ce_last_value = this.strat_var_ce_start_point === 0 ? ltp : this.strat_var_ce_start_point;

        logger.info(`Nifty PE Start Value: ${this.nifty_pe_last_value}, Nifty CE Start Value: ${this.nifty_ce_last_value}`);
    }

    _getStrikeDifference() {
        if (this.strikeDifference) return this.strikeDifference;

        const ceInstruments = this.instruments.filter(inst => inst.tradingsymbol.endsWith('CE'));
        if (ceInstruments.length < 2) {
            logger.error(`Not enough CE instruments to calculate strike difference.`);
            return 0;
        }

        ceInstruments.sort((a, b) => a.strike - b.strike);
        return Math.abs(ceInstruments[1].strike - ceInstruments[0].strike);
    }

    onTicksUpdate(ticks) {
        const currentPrice = ticks.last_price;
        if (!currentPrice) return;

        this._handlePeTrade(currentPrice);
        this._handleCeTrade(currentPrice);
        this._resetReferenceValues(currentPrice);
    }

    _checkSellMultiplierBreach(sellMultiplier) {
        if (sellMultiplier > this.strat_var_sell_multiplier_threshold) {
            logger.warn(`Sell multiplier ${sellMultiplier} breached threshold ${this.strat_var_sell_multiplier_threshold}`);
            return true;
        }
        return false;
    }

    async _handlePeTrade(currentPrice) {
        if (currentPrice <= this.nifty_pe_last_value) {
            this._logStableMarket(currentPrice);
            return;
        }

        const priceDiff = Math.round(currentPrice - this.nifty_pe_last_value);
        if (priceDiff > this.strat_var_pe_gap) {
            const sellMultiplier = Math.floor(priceDiff / this.strat_var_pe_gap);
            if (this._checkSellMultiplierBreach(sellMultiplier)) return;

            this.nifty_pe_last_value += this.strat_var_pe_gap * sellMultiplier;
            const totalQuantity = sellMultiplier * this.strat_var_pe_quantity;

            let tempGap = this.strat_var_pe_symbol_gap;
            while (true) {
                const instrument = this._findNiftySymbolFromGap("PE", currentPrice, tempGap);
                if (!instrument) {
                    logger.warn(`No suitable PE instrument found for gap ${tempGap}`);
                    return;
                }

                const symbolCode = `${this.strat_var_exchange}:${instrument.tradingsymbol}`;
                const quote = await this.broker.getQuote(symbolCode);

                if (quote[symbolCode].last_price < this.strat_var_min_price_to_sell) {
                    logger.info(`PE Price ${quote[symbolCode].last_price} too low, trying next strike.`);
                    tempGap -= this.strikeDifference;
                    if (tempGap < 0) break;
                    continue;
                }

                logger.info(`Executing PE sell: ${instrument.tradingsymbol} x ${totalQuantity}`);
                this._placeOrder(instrument.tradingsymbol, totalQuantity);
                this.pe_reset_gap_flag = 1;
                break;
            }
        }
    }

    async _handleCeTrade(currentPrice) {
        if (currentPrice >= this.nifty_ce_last_value) {
            this._logStableMarket(currentPrice);
            return;
        }

        const priceDiff = Math.round(this.nifty_ce_last_value - currentPrice);
        if (priceDiff > this.strat_var_ce_gap) {
            const sellMultiplier = Math.floor(priceDiff / this.strat_var_ce_gap);
            if (this._checkSellMultiplierBreach(sellMultiplier)) return;

            this.nifty_ce_last_value -= this.strat_var_ce_gap * sellMultiplier;
            const totalQuantity = sellMultiplier * this.strat_var_ce_quantity;

            let tempGap = this.strat_var_ce_symbol_gap;
            while (true) {
                const instrument = this._findNiftySymbolFromGap("CE", currentPrice, tempGap);
                if (!instrument) {
                    logger.warn(`No suitable CE instrument found for gap ${tempGap}`);
                    return;
                }

                const symbolCode = `${this.strat_var_exchange}:${instrument.tradingsymbol}`;
                const quote = await this.broker.getQuote(symbolCode);

                if (quote[symbolCode].last_price < this.strat_var_min_price_to_sell) {
                    logger.info(`CE Price ${quote[symbolCode].last_price} too low, trying next strike.`);
                    tempGap -= this.strikeDifference;
                    if (tempGap < 0) break;
                    continue;
                }

                logger.info(`Executing CE sell: ${instrument.tradingsymbol} x ${totalQuantity}`);
                this._placeOrder(instrument.tradingsymbol, totalQuantity);
                this.ce_reset_gap_flag = 1;
                break;
            }
        }
    }

    _resetReferenceValues(currentPrice) {
        if ((this.nifty_pe_last_value - currentPrice) > this.strat_var_pe_reset_gap && this.pe_reset_gap_flag) {
            logger.info(`Resetting PE value from ${this.nifty_pe_last_value} to ${currentPrice + this.strat_var_pe_reset_gap}`);
            this.nifty_pe_last_value = currentPrice + this.strat_var_pe_reset_gap;
        }

        if ((currentPrice - this.nifty_ce_last_value) > this.strat_var_ce_reset_gap && this.ce_reset_gap_flag) {
            logger.info(`Resetting CE value from ${this.nifty_ce_last_value} to ${currentPrice - this.strat_var_ce_reset_gap}`);
            this.nifty_ce_last_value = currentPrice - this.strat_var_ce_reset_gap;
        }
    }

    _findNiftySymbolFromGap(optionType, ltp, gap) {
        const targetStrike = optionType === "PE" ? ltp - gap : ltp + gap;
        const tolerance = this._getStrikeDifference() / 2;

        const eligibleInstruments = this.instruments.filter(inst =>
            inst.instrument_type === optionType &&
            inst.segment === "NFO-OPT" &&
            Math.abs(inst.strike - targetStrike) <= tolerance
        );

        if (eligibleInstruments.length === 0) return null;

        eligibleInstruments.sort((a, b) => Math.abs(a.strike - targetStrike) - Math.abs(b.strike - targetStrike));
        return eligibleInstruments[0];
    }

    _placeOrder(symbol, quantity) {
        // This method is simplified. The original had a retry loop.
        // For now, we just place the order.
        const orderDetails = {
            symbol,
            quantity,
            price: null, // Market order
            transaction_type: this.strat_var_trans_type,
            order_type: this.strat_var_order_type,
            variety: "REGULAR",
            exchange: this.strat_var_exchange,
            product: this.strat_var_product_type,
            tag: "Survivor"
        };

        // The original python code had a `place_order` method on the broker.
        // We will assume our JS broker implementations will also have this method.
        this.broker.placeOrder(orderDetails)
            .then(orderId => {
                if (orderId) {
                    logger.info(`Order placed successfully for ${symbol}. Order ID: ${orderId}`);
                    const newOrder = {
                        order_id: orderId,
                        symbol: symbol,
                        transaction_type: this.strat_var_trans_type,
                        quantity: quantity,
                        price: null,
                        timestamp: new Date().toISOString(),
                    };
                    this.orderManager.addOrder(newOrder);
                } else {
                    logger.error(`Order placement failed for ${symbol}.`);
                }
            })
            .catch(err => {
                logger.error(`Error placing order for ${symbol}: ${err.message}`);
            });
    }

    _logStableMarket(currentVal) {
        logger.info(
            `${this.strat_var_symbol_initials} Nifty under control. ` +
            `PE=${this.nifty_pe_last_value}, CE=${this.nifty_ce_last_value}, ` +
            `Current=${currentVal}, CE_Gap=${this.strat_var_ce_gap}, PE_Gap=${this.strat_var_pe_gap}`
        );
    }
}

module.exports = SurvivorStrategy;
