# trading-algo (JavaScript Version)
Code for certain trading strategies, now converted to Node.js.
1. Survivor Algo is Live

## Disclaimer:
This algorithm is provided for **educational** and **informational purposes** only. Trading in financial markets involves substantial risk, and you may lose all or more than your initial investment. By using this algorithm, you acknowledge that all trading decisions are made at your own risk and discretion. The creators of this algorithm assume no liability or responsibility for any financial losses or damages incurred through its use. **Always do your own research and consult with a qualified financial advisor before trading.**


## Setup

### 1. Install Dependencies

You will need a recent version of Node.js (v16 or higher is recommended) and npm.

Install dependencies:
```bash
npm install
```

### 2. Environment Configuration

1. Copy the sample environment file:
   ```bash
   cp .sample.env .env
   ```

2. Edit `.env` and fill in your broker credentials:
   ```bash
   # Broker Configuration - Supports Fyers, Zerodha
   BROKER_NAME=fyers  # or zerodha
   BROKER_API_KEY=<YOUR_API_KEY>
   BROKER_API_SECRET=<YOUR_API_SECRET>
   # items below can be skipped if not using TOTP (Fyers currently only has TOTP based login)
   BROKER_TOTP_ENABLE=false # or true
   BROKER_ID=<YOUR_BROKER_ID>
   BROKER_TOTP_REDIDRECT_URI=<YOUR_TOTP_REDIRECT_URI>
   BROKER_TOTP_KEY=<YOUR_TOTP_KEY>
   BROKER_TOTP_PIN=<YOUR_TOTP_PIN>
   BROKER_PASSWORD=<YOUR_BROKER_PASSWORD>  # Required for Zerodha
   ```

### 3. Running Strategies

Strategies should be placed in the `strategy/` folder.

#### Running the Survivor Strategy


**Basic usage (using default config):**
```bash
node strategy/survivor.js
```

**With custom parameters:**
```bash
node strategy/survivor.js \
    --symbol-initials NIFTY25JAN30 \
    --pe-gap 25 --ce-gap 25 \
    --pe-quantity 50 --ce-quantity 50 \
    --min-price-to-sell 15
```

**View current configuration:**
```bash
node strategy/survivor.js --show-config
```

### 4. Available Brokers

- **Fyers**: Supports REST API for historical data, quotes, and WebSocket for live data
- **Zerodha**: Supports KiteConnect API with order management and live data streaming

### 5. Core Components

- `brokers/`: Broker implementations (Fyers, Zerodha) in `.js` files.
- `dispatcher.js`: Data routing and event emission.
- `orders.js`: Order management utilities.
- `logger.js`: Logging configuration.
- `strategy/`: Place your trading strategies here. `SurvivorStrategy.js` contains the class, and `survivor.js` is the runner.

### Example Usage

```javascript
const ZerodhaBroker = require('./brokers/zerodha');
const FyersBroker = require('./brokers/fyers');
require('dotenv').config();

// Initialize broker based on environment
async function initializeBroker() {
    let broker;
    if (process.env.BROKER_NAME === 'fyers') {
        broker = new FyersBroker();
    } else {
        broker = new ZerodhaBroker();
    }

    try {
        await broker.authenticate();
        console.log('Broker authenticated successfully!');
        // Now you can use the broker instance to get data, place orders, etc.
        // const positions = await broker.getPositions();
        // console.log(positions);
    } catch (error) {
        console.error("Failed to authenticate broker:", error);
    }
}

initializeBroker();
```

For more details, check the individual broker implementations and example strategies in the `strategy/` folder.
