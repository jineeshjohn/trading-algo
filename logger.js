const winston = require('winston');
require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');

const logDir = path.join(__dirname, 'logs');

// Create the log directory if it does not exist
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir);
}

// Custom format
const logFormat = winston.format.printf(({ level, message, timestamp, ...metadata }) => {
  let msg = `${timestamp} - [${level}] - ${message} `;
  if (metadata) {
    // a simple way to stringify metadata
    msg += JSON.stringify(metadata);
  }
  return msg;
});

const fileRotateTransport = new winston.transports.DailyRotateFile({
  filename: path.join(logDir, 'system-%DATE%.log'),
  datePattern: 'YYYY-MM-DD',
  zippedArchive: true,
  maxSize: '20m',
  maxFiles: '7d',
  level: 'debug',
});

const consoleTransport = new winston.transports.Console({
  level: 'info',
  format: winston.format.combine(
    winston.format.colorize(),
    winston.format.timestamp({
      format: 'YYYY-MM-DD HH:mm:ss',
    }),
    logFormat
  ),
});


const logger = winston.createLogger({
  format: winston.format.combine(
    winston.format.timestamp({
      format: 'YYYY-MM-DD HH:mm:ss',
    }),
    winston.format.splat(),
    winston.format.json()
  ),
  transports: [
    fileRotateTransport,
    consoleTransport,
  ],
  exitOnError: false,
});

logger.info('Logging is set up.');

module.exports = logger;
