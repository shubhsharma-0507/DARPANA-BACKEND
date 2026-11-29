"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.wrap = exports.conflict = exports.notFound = exports.forbidden = exports.unauthorized = exports.badRequest = exports.AppError = void 0;
exports.parse = parse;
exports.errorHandler = errorHandler;
const zod_1 = require("zod");
class AppError extends Error {
    status;
    code;
    fieldErrors;
    constructor(status, code, message, fieldErrors) {
        super(message);
        this.status = status;
        this.code = code;
        this.fieldErrors = fieldErrors;
    }
}
exports.AppError = AppError;
const badRequest = (m, code = 'BAD_REQUEST') => new AppError(400, code, m);
exports.badRequest = badRequest;
const unauthorized = (m = 'Please sign in to continue') => new AppError(401, 'UNAUTHORIZED', m);
exports.unauthorized = unauthorized;
const forbidden = (m = 'You do not have permission to do this') => new AppError(403, 'FORBIDDEN', m);
exports.forbidden = forbidden;
const notFound = (m = 'Not found') => new AppError(404, 'NOT_FOUND', m);
exports.notFound = notFound;
const conflict = (m) => new AppError(409, 'CONFLICT', m);
exports.conflict = conflict;
const wrap = (fn) => (req, res, next) => { fn(req, res, next).catch(next); };
exports.wrap = wrap;
function parse(schema, data) {
    const r = schema.safeParse(data);
    if (!r.success)
        throw new AppError(422, 'VALIDATION_ERROR', 'Please check the highlighted fields', r.error.flatten().fieldErrors);
    return r.data;
}
function errorHandler(err, req, res, _next) {
    const requestId = req.requestId;
    if (err instanceof AppError) {
        return res.status(err.status).json({ code: err.code, message: err.message, fieldErrors: err.fieldErrors, requestId });
    }
    if (err instanceof zod_1.ZodError) {
        return res.status(422).json({ code: 'VALIDATION_ERROR', message: 'Invalid input', fieldErrors: err.flatten().fieldErrors, requestId });
    }
    if (err?.code === 11000) {
        return res.status(409).json({ code: 'DUPLICATE', message: 'This record already exists', requestId });
    }
    console.error('[unhandled]', requestId, err);
    res.status(500).json({ code: 'INTERNAL', message: 'Something went wrong. Please try again.', requestId });
}
