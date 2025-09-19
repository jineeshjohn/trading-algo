const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const inquirer = require('inquirer');
const logger = require('../logger');
const OrderTracker = require('../orders');
const dispatcher = require('../dispatcher'); // Singleton event emitter
const SurvivorStrategy = require('./SurvivorStrategy');
const ZerodhaBroker = require('../brokers/zerodha'); // Assuming Zerodha for now as per python script

// --- Main Application ---

async function main() {
    // 1. Configuration Loading
    const configPath = path.join(__dirname, 'configs', 'survivor.yml');
    const defaultConfig = yaml.load(fs.readFileSync(configPath, 'utf8')).default;

    // 2. Argument Parsing using yargs
    const argv = yargs(hideBin(process.argv))
        .config(defaultConfig)
        .option('symbol-initials', { type: 'string', description: 'Option series identifier (e.g., NIFTY25JAN30)' })
        .option('index-symbol', { type: 'string', description: 'Underlying index symbol (e.g., NSE:NIFTY 50)' })
        .option('pe-gap', { type: 'number', description: 'NIFTY upward movement to trigger PE sell' })
        .option('ce-gap', { type: 'number', description: 'NIFTY downward movement to trigger CE sell' })
        .option('pe-quantity', { type: 'number', description: 'Base quantity for PE trades' })
        .option('ce-quantity', { type: 'number', description: 'Base quantity for CE trades' })
        .option('min-price-to-sell', { type: 'number', description: 'Minimum option premium to execute trade' })
        .option('pe-reset-gap', { type: 'number', description: 'Favorable movement to reset PE reference' })
        .option('ce-reset-gap', { type: 'number', description: 'Favorable movement to reset CE reference' })
        .option('pe-start-point', { type: 'number', default: 0, description: 'Initial PE reference. 0 for current market price.' })
        .option('ce-start-point', { type: 'number', default: 0, description: 'Initial CE reference. 0 for current market price.' })
        .option('sell-multiplier-threshold', { type: 'number', description: 'Max position multiplier' })
        .option('show-config', { type: 'boolean', description: 'Display current config and exit' })
        .help()
        .alias('h', 'help')
        .argv;

    if (argv.showConfig) {
        console.log("Current Configuration:");
        console.log(JSON.stringify(argv, null, 2));
        process.exit(0);
    }

    // 3. Configuration Validation
    const proceed = await validateConfiguration(argv, defaultConfig);
    if (!proceed) {
        logger.info("Strategy execution cancelled by user.");
        process.exit(0);
    }

    try {
        // 4. Infrastructure Setup
        logger.info("Setting up trading infrastructure...");
        const broker = new ZerodhaBroker(); // As per python script, this is Zerodha specific
        await broker.authenticate();
        logger.info("Broker authenticated successfully.");

        const orderTracker = new OrderTracker();

        const strategy = new SurvivorStrategy(broker, argv, orderTracker);
        await strategy.initialize();
        logger.info("Strategy initialized successfully.");

        // 5. WebSocket and Event Loop Setup
        const quoteData = await broker.getQuote(argv.indexSymbol);
        const instrumentToken = quoteData[argv.indexSymbol].instrument_token;

        broker.setSubscribeSymbols([argv.indexSymbol]); // We only need ticks for the index
        broker.kite_ws.on('ticks', (ticks) => {
            // The dispatcher will receive the ticks and emit a 'data' event
            // We find the tick for our specific instrument token
            const relevantTick = ticks.find(t => t.instrument_token === instrumentToken);
            if(relevantTick) {
                dispatcher.dispatch(relevantTick);
            }
        });

        broker.connectWebsocket();

        // The "main loop" is now event-driven
        dispatcher.on('data', (tickData) => {
            logger.debug(`Processing tick for token ${tickData.instrument_token}`);
            strategy.onTicksUpdate(tickData);
        });

        logger.info("🚀 Survivor strategy is now running. Waiting for market data...");

    } catch (error) {
        logger.error(`A fatal error occurred: ${error.message}`);
        console.error(error.stack);
        process.exit(1);
    }
}


async function validateConfiguration(config, defaultConfig) {
    const unchanged_values = [];
    for (const key in defaultConfig) {
        if (config[key] === defaultConfig[key]) {
            unchanged_values.push(key);
        }
    }

    if (unchanged_values.length === 0) {
        logger.info("✅ All critical parameters have been updated from defaults.");
        return true;
    }

    console.log("\n" + "=".repeat(80));
    console.log("⚠️  CONFIGURATION WARNING");
    console.log("=".repeat(80));
    console.log("Some configuration values are still at their defaults:");
    unchanged_values.forEach(key => console.log(`  - ${key}: ${config[key]} (default)`));
    console.log("=".repeat(80));

    const questions = [{
        type: 'confirm',
        name: 'proceed',
        message: 'Do you want to proceed with this configuration?',
        default: false
    }];

    const answers = await inquirer.prompt(questions);
    return answers.proceed;
}


// --- Execute ---
main().catch(err => {
    logger.error("An unhandled error occurred in main execution:", err);
    process.exit(1);
});
