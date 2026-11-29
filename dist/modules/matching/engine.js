"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DOCTOR_NOTE = exports.DISCLAIMER = exports.WEIGHTS = exports.RULES_VERSION = void 0;
exports.buildKbIndex = buildKbIndex;
exports.resolveIngredient = resolveIngredient;
exports.profileCompleteness = profileCompleteness;
exports.computeMatch = computeMatch;
/**
 * Deterministic Skin Match engine. NO generative AI is involved here (PRD 6.2).
 * Pure functions => fully unit-testable.
 */
exports.RULES_VERSION = 'v1.0.0';
exports.WEIGHTS = { skinType: 30, concern: 25, sensitivity: 25, twin: 10, climate: 5, preferences: 5 };
exports.DISCLAIMER = "Based on the information you shared and the product's listed ingredients. Not medical advice. Patch-test new products and stop use if irritation occurs.";
exports.DOCTOR_NOTE = 'Please check with your doctor.';
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const FRAGRANCE_TERMS = ['fragrance', 'parfum', 'aroma', 'perfume'];
function buildKbIndex(kb) {
    const idx = new Map();
    for (const e of kb) {
        idx.set(norm(e.canonicalName), e);
        e.aliases.forEach((a) => idx.set(norm(a), e));
    }
    return idx;
}
function resolveIngredient(name, idx) {
    const n = norm(name);
    const hit = idx.get(n);
    const flags = new Set(hit?.flags ?? []);
    if (FRAGRANCE_TERMS.some((t) => n === t || n.startsWith(t + ' ')))
        flags.add('fragrance');
    return { name: hit?.canonicalName ?? n, flags };
}
function allergenMatches(allergy, ingredient, raw) {
    const a = norm(allergy);
    if (!a)
        return false;
    if (FRAGRANCE_TERMS.includes(a) && ingredient.flags.has('fragrance'))
        return true;
    const r = norm(raw);
    return ingredient.name === a || r === a || r.includes(a) || ingredient.name.includes(a);
}
function profileCompleteness(p) {
    const fields = [p.skinType && p.skinType !== 'not_sure', p.concerns?.length, p.sensitivity, p.climate, p.ageBand, p.preferences && Object.keys(p.preferences).length];
    return fields.filter(Boolean).length / fields.length;
}
function computeMatch(profile, product, kb, twin, now = new Date()) {
    const idx = buildKbIndex(kb);
    const resolved = product.ingredients.map((raw) => ({ raw, ...resolveIngredient(raw, idx) }));
    const reasons = [];
    const warnings = [];
    const blocks = [];
    const hasIngredients = resolved.length > 0;
    // ---- 1. Hard blocks ----
    for (const allergy of profile.allergies ?? []) {
        const hit = resolved.find((r) => allergenMatches(allergy, r, r.raw));
        if (hit)
            blocks.push(`Contains "${hit.raw}", which matches "${allergy}" on your avoid list.`);
    }
    if (profile.pregnant === true) {
        const hit = resolved.find((r) => r.flags.has('pregnancy_caution'));
        if (hit)
            blocks.push(`Contains "${hit.raw}", an ingredient often flagged for caution during pregnancy.`);
    }
    // ---- 2. Warnings ----
    const irritants = resolved.filter((r) => r.flags.has('irritant') || r.flags.has('drying_alcohol'));
    const hasFragrance = resolved.some((r) => r.flags.has('fragrance'));
    const comedogenic = resolved.filter((r) => r.flags.has('comedogenic'));
    if (profile.sensitivity && profile.sensitivity !== 'none' && (irritants.length || hasFragrance)) {
        warnings.push('May be irritating for sensitive skin: ' + [...irritants.map((i) => i.raw), ...(hasFragrance ? ['fragrance'] : [])].slice(0, 4).join(', ') + '.');
    }
    if (profile.concerns?.includes('acne') && comedogenic.length) {
        warnings.push(`Contains ingredients that can clog pores for some acne-prone skin: ${comedogenic.slice(0, 3).map((c) => c.raw).join(', ')}.`);
    }
    // My Shelf conflict: retinoid + acid / duplicate actives
    const productFlags = new Set(resolved.flatMap((r) => [...r.flags]));
    for (const shelf of profile.shelfIngredients ?? []) {
        const sf = new Set(shelf.flatMap((n) => [...resolveIngredient(n, idx).flags]));
        if ((productFlags.has('active_retinoid') && sf.has('active_acid')) || (productFlags.has('active_acid') && sf.has('active_retinoid'))) {
            warnings.push('Possible routine conflict: this product and an item on My Shelf contain strong actives (retinoid + exfoliating acid). Check product instructions or ask a qualified professional.');
            break;
        }
    }
    if (!hasIngredients)
        warnings.push('Full ingredient list is missing, so we could not check this product against your profile.');
    else if (!product.ingredientsVerified)
        warnings.push('Ingredient list has not been verified by our team yet.');
    // ---- 3. Score (missing data is NEVER treated as a positive) ----
    let skinType = exports.WEIGHTS.skinType / 2;
    if (profile.skinType && profile.skinType !== 'not_sure' && product.skinTypes.length) {
        if (product.skinTypes.includes('all') || product.skinTypes.includes(profile.skinType)) {
            skinType = exports.WEIGHTS.skinType;
            reasons.push(`Listed as suitable for ${profile.skinType} skin.`);
        }
        else {
            skinType = 0;
            reasons.push(`Not listed as suitable for ${profile.skinType} skin.`);
        }
    }
    else
        reasons.push('Skin type fit could not be fully checked (missing profile or product data).');
    let concern = exports.WEIGHTS.concern / 2;
    if (profile.concerns?.length && product.concerns.length) {
        const covered = profile.concerns.filter((c) => product.concerns.includes(c));
        concern = Math.round((covered.length / profile.concerns.length) * exports.WEIGHTS.concern);
        if (covered.length)
            reasons.push(`Targets your concern${covered.length > 1 ? 's' : ''}: ${covered.join(', ')}.`);
        else
            reasons.push('Does not list any of your selected concerns.');
    }
    let sensitivity = exports.WEIGHTS.sensitivity / 2;
    if (profile.sensitivity && hasIngredients) {
        const pen = profile.sensitivity === 'none' ? 0 : profile.sensitivity === 'mild' ? 6 : 10;
        sensitivity = Math.max(0, exports.WEIGHTS.sensitivity - pen * (irritants.length + (hasFragrance ? 1 : 0)));
        if (sensitivity === exports.WEIGHTS.sensitivity)
            reasons.push('No common irritants found in the listed ingredients.');
    }
    let twinScore = exports.WEIGHTS.twin / 2;
    if (twin && twin.count >= 5) {
        twinScore = Math.round((twin.avgRating / 5) * exports.WEIGHTS.twin);
        reasons.push(`${twin.count} shoppers with a similar profile rated this ${twin.avgRating.toFixed(1)}/5.`);
    }
    else
        reasons.push('Not enough reviews from similar profiles yet.');
    let climate = exports.WEIGHTS.climate / 2;
    if (profile.climate)
        climate = profile.climate === 'hot_humid' && comedogenic.length ? 0 : exports.WEIGHTS.climate;
    let prefs = exports.WEIGHTS.preferences / 2;
    const wants = [];
    if (profile.preferences?.fragranceFree)
        wants.push(!!product.fragranceFree && !hasFragrance);
    if (profile.preferences?.vegan)
        wants.push(!!product.vegan);
    if (profile.preferences?.crueltyFree)
        wants.push(!!product.crueltyFree);
    if (wants.length) {
        prefs = Math.round((wants.filter(Boolean).length / wants.length) * exports.WEIGHTS.preferences);
        if (wants.some((w) => !w))
            reasons.push('Does not meet all of your preferences.');
    }
    const score = Math.max(0, Math.min(100, Math.round(skinType + concern + sensitivity + twinScore + climate + prefs)));
    // ---- 4. Level ----
    let level;
    if (blocks.length || score < 40)
        level = 'not_recommended';
    else if (warnings.length || score < 60)
        level = 'caution';
    else if (score < 80)
        level = 'good';
    else
        level = 'great';
    // ---- 5. Confidence ----
    const completeness = profileCompleteness(profile);
    const confidence = !hasIngredients || !product.ingredientsVerified || completeness < 0.3 ? 'Low'
        : completeness >= 0.7 ? 'High' : 'Medium';
    const doctor = (profile.conditions?.some((c) => c && c !== 'none' && c !== 'prefer_not_to_say')) || profile.pregnant === true || !!profile.treatments?.length;
    return {
        score, level, confidence, reasons, warnings, blocks, disclaimer: exports.DISCLAIMER,
        doctorNote: doctor ? exports.DOCTOR_NOTE : undefined, rulesVersion: exports.RULES_VERSION, generatedAt: now.toISOString(),
    };
}
