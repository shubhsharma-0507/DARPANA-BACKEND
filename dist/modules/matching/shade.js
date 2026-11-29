"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.undertoneFromQuiz = undertoneFromQuiz;
exports.undertoneDistance = undertoneDistance;
exports.rankShades = rankShades;
function undertoneFromQuiz(q) {
    const votes = { cool: 0, neutral: 0, warm: 0, olive: 0 };
    if (q.jewellery === 'silver')
        votes.cool++;
    else if (q.jewellery === 'gold')
        votes.warm++;
    else
        votes.neutral++;
    if (q.veins === 'blue')
        votes.cool++;
    else if (q.veins === 'green')
        votes.olive++;
    else
        votes.neutral++;
    if (q.sunReaction === 'burns')
        votes.cool++;
    else if (q.sunReaction === 'tans_easily')
        votes.warm++;
    else if (q.sunReaction === 'rarely_burns')
        votes.olive++;
    else
        votes.neutral++;
    // green veins + gold often reads warm; olive needs two olive-ish votes
    if (q.veins === 'green' && q.jewellery === 'gold')
        votes.warm++;
    return (Object.entries(votes).sort((a, b) => b[1] - a[1])[0][0]);
}
const NEIGHBOURS = { cool: ['neutral'], neutral: ['cool', 'warm', 'olive'], warm: ['neutral', 'olive'], olive: ['warm', 'neutral'] };
function undertoneDistance(a, b) { return a === b ? 0 : NEIGHBOURS[a].includes(b) ? 0.75 : 1.75; }
function rankShades(target, candidates, exclude = []) {
    return candidates
        .filter((c) => c.depth != null && c.undertone != null && !exclude.includes(c.variantId))
        .map((c) => {
        const distance = Math.abs(c.depth - target.depth) + undertoneDistance(target.undertone, c.undertone);
        const confidence = !c.swatchVerified ? 'Low' : distance <= 0.5 ? 'High' : distance <= 1.5 ? 'Medium' : 'Low';
        return { ...c, distance, confidence };
    })
        .sort((a, b) => a.distance - b.distance)
        .slice(0, 3);
}
