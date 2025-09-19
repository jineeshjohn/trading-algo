/**
 * Minimal base class for brokers.
 * Handles authentication and lists available functions.
 */
class BrokerBase {
  constructor() {
    this.authenticated = false;
    this.accessToken = null;
    this.env = process.env;
  }

  /**
   * Authenticate with the broker. To be implemented by subclasses.
   * @returns {Promise<string|null>} Access token if successful.
   */
  authenticate() {
    return Promise.reject(new Error('Subclasses must implement authenticate()'));
  }

  /**
   * List available public methods (excluding private and base methods).
   * @returns {string[]} A sorted list of public method names.
   */
  listFunctions() {
    const baseMethods = new Set(Object.getOwnPropertyNames(BrokerBase.prototype));
    const allMethods = new Set(Object.getOwnPropertyNames(Object.getPrototypeOf(this)));

    const publicMethods = [...allMethods].filter(name => {
      return !baseMethods.has(name) && !name.startsWith('_') && name !== 'constructor';
    });

    return publicMethods.sort();
  }
}

module.exports = BrokerBase;
