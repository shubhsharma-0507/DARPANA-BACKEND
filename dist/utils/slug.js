"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.escapeRegex = exports.slugify = void 0;
const slugify = (s) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
exports.slugify = slugify;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
exports.escapeRegex = escapeRegex;
