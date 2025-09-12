const EventEmitter = require('events');
const logger = require('./logger');

/**
 * Routes incoming market data to registered listeners.
 * This class uses Node.js's EventEmitter to broadcast data.
 * Instead of a single queue, consumers can listen for the 'data' event.
 *
 * @example
 * const dispatcher = new DataDispatcher();
 * dispatcher.on('data', (marketData) => {
 *   console.log('Received data:', marketData);
 * });
 *
 * dispatcher.dispatch({ symbol: 'NIFTY', price: 18000 });
 */
class DataDispatcher extends EventEmitter {
  constructor() {
    super();
    logger.debug('DataDispatcher (EventEmitter) initialized.');
  }

  /**
   * Dispatch a data item to all registered listeners.
   *
   * @param {object} data - The data item (e.g., market data bar) to be dispatched.
   */
  dispatch(data) {
    try {
      this.emit('data', data);
      logger.debug('Dispatched data to listeners.');
    } catch (e) {
      logger.error(`Error dispatching data: ${e.message}`, { error: e });
    }
  }
}

// Export a singleton instance, as the original design implies a central dispatcher
module.exports = new DataDispatcher();
