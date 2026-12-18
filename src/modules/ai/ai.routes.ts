import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { env } from '../../config/env';
import { optionalAuth } from '../../middleware/auth';
import { Ingredient, Listing, Product, Variant } from '../../models/catalog';
import { notFound, parse, wrap } from '../../utils/errors';
import { askModel, openRouter } from './provider';
import { MAKEUP_SUGGESTER_SYSTEM_PROMPT, makeupOutputSchema, MakeupOutput } from './prompts/makeupSuggester';

const r = Router();
const limiter = rateLimit({ windowMs: 60e3, limit: 8, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user?.id ?? req.ip ?? 'anon' });
r.use(optionalAuth, limiter);

/** Explain an ingredient using ONLY admin-verified knowledge-base text. */
r.post('/ingredient', wrap(async (req, res) => {
  const { name } = parse(z.object({ name: z.string().min(2).max(80) }), req.body);
  const n = name.toLowerCase().trim();
  const i = await Ingredient.findOne({ $or: [{ canonicalName: n }, { aliases: n }], verified: true }).lean();
  if (!i) throw notFound('We do not have a verified explanation for this ingredient yet');
  const ctx = `Ingredient: ${i.canonicalName}\nFunction: ${i.function ?? 'n/a'}\nNotes: ${i.explanation ?? 'n/a'}`;
  const out = await askModel(openRouter, ctx, `Explain "${i.canonicalName}" simply for a shopper.`);
  res.json({ ingredient: i.canonicalName, answer: out.fallback ? (i.explanation ?? out.answer) : out.answer, source: 'Darpana ingredient guide' });
}));

/** Product Q&A grounded in an approved product. No user identity or health data is sent to the model. */
r.post('/product-question', wrap(async (req, res) => {
  const { productId, question } = parse(z.object({ productId: z.string().length(24), question: z.string().min(3).max(300) }), req.body);
  const p = await Product.findOne({ _id: productId, approvalStatus: 'approved' }).lean();
  if (!p) throw notFound('Product not found');
  const ctx = [`Title: ${p.title}`, `Description: ${p.shortDescription ?? ''} ${p.description ?? ''}`.slice(0, 1500), `Usage: ${p.usage ?? 'n/a'}`, `Ingredients: ${p.ingredients.join(', ') || 'not listed'}`, `Finish: ${p.finish ?? 'n/a'}; Coverage: ${p.coverage ?? 'n/a'}`].join('\n');
  res.json(await askModel(openRouter, ctx, question));
}));

const makeupInputSchema = z.object({
  occasion: z.enum(['daily', 'office', 'wedding', 'party', 'festival', 'date']).default('daily'),
  lookStyle: z.enum(['natural', 'glam', 'bold', 'minimal', 'traditional']).default('natural'),
  depth: z.number().int().min(1).max(10).default(5),
  undertone: z.enum(['cool', 'neutral', 'warm', 'olive']).default('neutral'),
  skinType: z.enum(['dry', 'oily', 'combination', 'normal', 'sensitive']).default('normal'),
  avoidIngredients: z.array(z.string().max(60)).max(20).default([]),
  fragranceFree: z.boolean().default(false),
  vegan: z.boolean().default(false),
  budgetMax: z.number().min(100).max(50000).optional(),
  note: z.string().max(200).optional(),
  language: z.string().max(30).default('English'),
  mediaHint: z.string().max(120).optional(),
});

function hasAvoidedIngredient(ingredients: string[], avoid: string[]): boolean {
  if (!avoid.length) return false;
  const lower = ingredients.map((i) => i.toLowerCase());
  return avoid.some((a) => {
    const needle = a.toLowerCase().trim();
    return needle && lower.some((ing) => ing.includes(needle));
  });
}

function buildRuleBasedLook(
  input: z.infer<typeof makeupInputSchema>,
  candidates: Array<{
    id: string;
    name: string;
    brand: string;
    category: string;
    finish?: string;
    price: number;
    shades: { name: string; depth?: number; undertone?: string }[];
  }>
): MakeupOutput {
  const areas: Array<'base' | 'eyes' | 'brows' | 'cheeks' | 'lips' | 'finish'> = ['base', 'eyes', 'brows', 'cheeks', 'lips', 'finish'];
  const areaKeywords: Record<string, string[]> = {
    base: ['foundation', 'concealer', 'primer', 'bb', 'cc', 'tint', 'powder', 'serum', 'cream'],
    eyes: ['eye', 'kajal', 'liner', 'mascara', 'shadow'],
    brows: ['brow', 'pencil'],
    cheeks: ['blush', 'cheek', 'bronzer', 'highlighter'],
    lips: ['lip', 'lipstick', 'gloss', 'tint', 'balm'],
    finish: ['setting', 'mist', 'spray', 'compact', 'powder'],
  };
  const used = new Set<string>();
  const steps = areas.map((area) => {
    const kws = areaKeywords[area];
    const pick =
      candidates.find((c) => !used.has(c.id) && kws.some((k) => `${c.name} ${c.category}`.toLowerCase().includes(k))) ??
      candidates.find((c) => !used.has(c.id)) ??
      null;
    if (pick) used.add(pick.id);
    const shades = pick ? pick.shades.slice(0, 3).map((s) => s.name) : [];
    const tipsByArea: Record<string, string> = {
      base: `Prep ${input.skinType} skin with a light layer and blend evenly for a ${input.lookStyle} finish.`,
      eyes: `Define the lash line softly to complement your ${input.occasion} look.`,
      brows: `Brush brows upward with light, hair-like strokes.`,
      cheeks: `Tap onto the apples of your cheeks and blend toward your temples.`,
      lips: `Apply from the center outward; blot once for longer wear.`,
      finish: `Lock in the look lightly so it stays fresh through your ${input.occasion}.`,
    };
    return {
      area,
      instruction: tipsByArea[area],
      productId: pick ? pick.id : null,
      shadeOptions: shades,
      whyItFits: pick
        ? `Picked from Darpana's verified catalogue for ${input.skinType} skin and ${input.undertone} undertone.`
        : `No exact in-stock match needed for this step; focus on technique.`,
    };
  });

  const styleTitle = input.lookStyle.charAt(0).toUpperCase() + input.lookStyle.slice(1);
  const occTitle = input.occasion.charAt(0).toUpperCase() + input.occasion.slice(1);
  return {
    lookName: `${styleTitle} ${occTitle} Glow`,
    summary: `A curated ${input.lookStyle} look tailored for ${input.occasion} wear, suited to ${input.skinType} skin with a ${input.undertone} undertone (based on what you shared).`,
    confidence: candidates.length >= 3 ? 'high' : candidates.length > 0 ? 'medium' : 'low',
    steps,
    tips: [
      'Always patch-test new formulations behind the ear before full application.',
      input.fragranceFree ? 'Filtered strictly for fragrance-free formulations.' : 'Apply thin layers for natural longevity.',
    ],
    avoid: input.avoidIngredients,
    notes: candidates.length
      ? 'All products are verified, approved, and in stock on Darpana.'
      : 'No matching in-stock products met every filter; showing technique steps.',
    disclaimer: 'Cosmetic guidance only, not medical advice. Check full INCI lists if you have known allergies.',
  };
}

/** AI Makeup Suggester: filters approved in-stock products in code, then ranks/explains via OpenRouter or rule-based fallback. */
r.post('/makeup-suggestions', wrap(async (req, res) => {
  const input = parse(makeupInputSchema, req.body);

  // 1. Fetch approved, in-stock listings & products
  const listings = await Listing.find({ status: 'approved', stock: { $gt: 0 } })
    .limit(120)
    .populate('sellerId', 'shopName status')
    .lean();

  const activeListings = listings.filter((l: any) => l.sellerId?.status === 'approved');
  const productIds = [...new Set(activeListings.map((l: any) => String(l.productId)))];
  const products = await Product.find({ _id: { $in: productIds }, approvalStatus: 'approved' })
    .populate('brandId', 'name')
    .populate('categoryId', 'name')
    .lean();

  const variants = await Variant.find({ productId: { $in: productIds } }).lean();
  const variantsByProduct = new Map<string, any[]>();
  for (const v of variants) {
    const pid = String(v.productId);
    variantsByProduct.set(pid, [...(variantsByProduct.get(pid) ?? []), v]);
  }

  const listingByProduct = new Map<string, any>();
  for (const l of activeListings) {
    const pid = String(l.productId);
    const existing = listingByProduct.get(pid);
    if (!existing || l.price < existing.price) listingByProduct.set(pid, l);
  }

  // 2. Filter in code: allergens, fragrance-free, vegan, budget
  const candidates: Array<{
    id: string;
    name: string;
    brand: string;
    category: string;
    finish?: string;
    price: number;
    stock: number;
    seller: string;
    image?: string;
    listingId: string;
    variantId: string;
    ingredients: string[];
    shades: { name: string; depth?: number; undertone?: string }[];
    tags: string[];
  }> = [];

  for (const p of products as any[]) {
    const pid = String(p._id);
    const l = listingByProduct.get(pid);
    if (!l) continue;
    if (input.budgetMax && l.price > input.budgetMax) continue;
    if (input.fragranceFree && !p.fragranceFree) continue;
    if (input.vegan && !p.vegan) continue;
    if (hasAvoidedIngredient(p.ingredients ?? [], input.avoidIngredients)) continue;

    const pVars = variantsByProduct.get(pid) ?? [];
    const shades = pVars
      .filter((v) => v.name)
      .map((v) => ({ name: v.name, depth: v.depth, undertone: v.undertone }));

    candidates.push({
      id: pid,
      name: p.title,
      brand: p.brandId?.name ?? 'Darpana Atelier',
      category: p.categoryId?.name ?? 'Beauty',
      finish: p.finish,
      price: l.price,
      stock: l.stock,
      seller: l.sellerId?.shopName ?? 'Verified Seller',
      image: p.images?.[0],
      listingId: String(l._id),
      variantId: String(l.variantId ?? pVars[0]?._id ?? ''),
      ingredients: p.ingredients ?? [],
      shades,
      tags: [p.fragranceFree ? 'fragrance-free' : '', p.vegan ? 'vegan' : ''].filter(Boolean),
    });
    if (candidates.length >= 40) break;
  }

  let result: MakeupOutput | null = null;
  let usedFallback = true;

  // 3. Call OpenRouter if API key is configured
  if (env.OPENROUTER_API_KEY && candidates.length > 0) {
    const compactCandidates = candidates.map((c) => ({
      id: c.id,
      name: c.name,
      brand: c.brand,
      category: c.category,
      finish: c.finish,
      price: c.price,
      shades: c.shades.slice(0, 6),
      tags: c.tags,
    }));
    const userPayload = JSON.stringify({
      USER_INPUT: {
        occasion: input.occasion,
        lookStyle: input.lookStyle,
        depth: input.depth,
        undertone: input.undertone,
        skinType: input.skinType,
        avoid: input.avoidIngredients,
        fragranceFree: input.fragranceFree,
        vegan: input.vegan,
        note: input.note ?? '',
        language: input.language,
      },
      CANDIDATE_PRODUCTS: compactCandidates,
    });

    const models = (process.env.OPENROUTER_MODELS || 'meta-llama/llama-3.3-70b-instruct:free,google/gemma-2-9b-it:free')
      .split(',')
      .map((m) => m.trim())
      .filter(Boolean);

    for (const model of models) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 20_000);
        const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: 0.5,
            max_tokens: 900,
            messages: [
              { role: 'system', content: MAKEUP_SUGGESTER_SYSTEM_PROMPT },
              { role: 'user', content: userPayload },
            ],
          }),
        });
        clearTimeout(timer);
        if (!resp.ok) continue;
        const data: any = await resp.json();
        const raw = data?.choices?.[0]?.message?.content?.trim() ?? '';
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = makeupOutputSchema.safeParse(JSON.parse(cleaned));
        if (parsed.success) {
          // Drop unknown productIds & re-check allergens
          const candidateMap = new Map(candidates.map((c) => [c.id, c]));
          parsed.data.steps = parsed.data.steps.map((st) => {
            const c = st.productId ? candidateMap.get(st.productId) : undefined;
            if (!c || hasAvoidedIngredient(c.ingredients, input.avoidIngredients)) {
              return { ...st, productId: null, shadeOptions: [] };
            }
            return st;
          });
          result = parsed.data;
          usedFallback = false;
          break;
        }
      } catch {
        // Try next model
      }
    }
  }

  if (!result) {
    result = buildRuleBasedLook(input, candidates);
  }

  const candidateMap = new Map(candidates.map((c) => [c.id, c]));
  const enrichedSteps = result.steps.map((st) => {
    const c = st.productId ? candidateMap.get(st.productId) : undefined;
    return {
      ...st,
      product: c
        ? {
            id: c.id,
            name: c.name,
            brand: c.brand,
            price: c.price,
            stock: c.stock,
            seller: c.seller,
            image: c.image,
            listingId: c.listingId,
            variantId: c.variantId,
          }
        : null,
    };
  });

  res.json({
    ...result,
    steps: enrichedSteps,
    fallback: usedFallback,
  });
}));

export default r;
