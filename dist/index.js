"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = handler;
const mongoose_1 = __importDefault(require("mongoose"));
const app_1 = require("./app");
const env_1 = require("./config/env");
const app = (0, app_1.createApp)();
let connectionPromise = null;
async function connectDB() {
    if (mongoose_1.default.connection.readyState === 1) {
        return;
    }
    if (!connectionPromise) {
        connectionPromise = mongoose_1.default.connect(env_1.env.MONGODB_URI, {
            autoIndex: false,
        }).catch((error) => {
            connectionPromise = null;
            throw error;
        });
    }
    await connectionPromise;
}
async function handler(req, res) {
    try {
        await connectDB();
        return app(req, res);
    }
    catch (error) {
        console.error('API Handler Error:', error);
        if (!res.headersSent) {
            return res.status(500).json({
                ok: false,
                message: 'Internal Server Error',
            });
        }
    }
}
