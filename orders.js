const fs = require('fs');
const path = require('path');
const logger = require('./logger');

class OrderTracker {
  /**
   * Manages placing, tracking, and persisting orders.
   * Stores all orders in a dictionary with order_id as key.
   * Keeps track of the current active order.
   * Data is saved to and loaded from a JSON file.
   */
  constructor(ordersFile = 'artifacts/orders_data.json') {
    this.ordersFile = ordersFile;
    this._allOrders = {};
    this._currentOrder = null;
    this._orderIdsCompleted = [];
    this._orderTypesSummary = {};
    this._loadOrders(); // Load orders when the manager is initialized
  }

  _loadOrders() {
    /**
     * Loads all orders from the JSON file into the _allOrders dictionary.
     * This is a private helper method.
     */
    const dir = path.dirname(this.ordersFile);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    if (fs.existsSync(this.ordersFile) && fs.statSync(this.ordersFile).size > 0) {
      try {
        const data = fs.readFileSync(this.ordersFile, 'utf8');
        this._allOrders = JSON.parse(data);
        logger.info(`Loaded ${Object.keys(this._allOrders).length} orders from '${this.ordersFile}'.`);

        if (Object.keys(this._allOrders).length > 0) {
          const latestOrder = Object.values(this._allOrders).reduce((latest, order) => {
            if (!order.timestamp) return latest;
            if (!latest || new Date(order.timestamp) > new Date(latest.timestamp)) {
              return order;
            }
            return latest;
          }, null);
          this._currentOrder = latestOrder;

          if (this._currentOrder) {
            logger.info(`Current order set to: ${this._currentOrder.order_id}`);
          } else {
            logger.info('No valid current order found among loaded orders.');
          }
        }
      } catch (e) {
        if (e instanceof SyntaxError) {
          logger.error(`Error decoding JSON from '${this.ordersFile}'. Starting with empty orders.`);
        } else {
          logger.error(`An unexpected error occurred while loading orders: ${e}`);
        }
        this._allOrders = {};
        this._currentOrder = null;
      }
    } else {
      logger.info(`No existing order file found at '${this.ordersFile}'. Starting fresh.`);
      this._allOrders = {};
      this._currentOrder = null;
    }
  }

  _saveOrders() {
    /**
     * Saves all orders from the _allOrders dictionary to the JSON file.
     * This is a private helper method.
     */
    try {
      const dir = path.dirname(this.ordersFile);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const data = JSON.stringify(this._allOrders, null, 4); // indent for pretty printing
      fs.writeFileSync(this.ordersFile, data, 'utf8');
      logger.info(`Saved ${Object.keys(this._allOrders).length} orders to '${this.ordersFile}'.`);
    } catch (e) {
      logger.error(`Error saving orders to '${this.ordersFile}': ${e}`);
    }
  }

  addOrder(orderDetails) {
    /**
     * Adds a new order.
     * @param {object} orderDetails - A dictionary containing the details of the order. It MUST include a unique 'order_id'.
     */
    const orderId = orderDetails.order_id;
    if (!orderId) {
      logger.error("Cannot place order: 'order_id' is missing from orderDetails.");
      return;
    }

    if (!orderDetails.timestamp) {
      orderDetails.timestamp = new Date().toISOString();
    }

    this._currentOrder = orderDetails;
    logger.info(`Order being placed: ${JSON.stringify(this._currentOrder)}`);

    if (this._allOrders[orderId]) {
      logger.warn(`Order with ID '${orderId}' already exists. Updating existing order.`);
    }
    this._allOrders[orderId] = this._currentOrder;
    logger.info(`Order '${orderId}' added/updated in in-memory dictionary.`);

    this._saveOrders();
    logger.info('Orders saved to disk.');
  }

  get currentOrder() {
    return this._currentOrder;
  }

  get allOrders() {
    return { ...this._allOrders }; // Return a copy
  }

  get completedOrderIds() {
    return [...this._orderIdsCompleted]; // Return a copy
  }

  get completedOrders() {
    return this._orderIdsCompleted
      .map(id => this._allOrders[id])
      .filter(Boolean); // filter out undefined if id not found
  }

  get nonCompletedOrderIds() {
    const completedSet = new Set(this._orderIdsCompleted);
    return Object.keys(this._allOrders).filter(id => !completedSet.has(id));
  }

  get nonCompletedOrders() {
    const completedSet = new Set(this._orderIdsCompleted);
    return Object.keys(this._allOrders)
      .filter(id => !completedSet.has(id))
      .map(id => this._allOrders[id]);
  }

  getOrderByIde(orderId) {
    return this._allOrders[orderId] || null;
  }

  getTotalOrdersCount() {
    return Object.keys(this._allOrders).length;
  }

  getAllOrdersAsList() {
    return Object.values(this._allOrders);
  }

  completeOrder(orderId) {
    if (this._allOrders[orderId]) {
      if (!this._orderIdsCompleted.includes(orderId)) {
        this._orderIdsCompleted.push(orderId);
        const transactionType = this._allOrders[orderId].transaction_type;
        if (transactionType) {
            this._orderTypesSummary[transactionType] = (this._orderTypesSummary[transactionType] || 0) + 1;
        }
        logger.info(`Order '${orderId}' marked as completed.`);
      } else {
        logger.warn(`Order '${orderId}' already marked as completed.`);
      }
      return true;
    } else {
      logger.error(`Order '${orderId}' not found in the order tracker.`);
      return false;
    }
  }
}

module.exports = OrderTracker;
