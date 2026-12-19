import { rateLimit } from 'express-rate-limit';
import { Schema, type Connection } from 'mongoose';
import { z } from 'zod';
import { handleServiceError, writeProtectedRouter, type AccountStore } from './auth.ts';
import { AssistantUnavailable, assistantFailureResponse, classifyWithGemini, composeWithGemini, projectPublicListings, type LookupDecision, type AssistantDecision, type AssistantContext, type ClassifyAssistantQuestion, type ComposeAssistantReply } from './assistant-gemini.ts';
import { listCareDirectory } from './care-directory.ts';
import { listComparablePublicOffers, listPublicOffers } from './inventory.ts';
import { containsPrivateData, isClinicalRequest } from './assistant-privacy.ts';
import type { InventoryModels } from './models.ts';

interface Answer {
  text: string;
  source: 'Sheba-Care help' | 'Sheba-Care listings' | 'Gemini general knowledge';
  records: Record<string, string | number>[];
  generated?: boolean;
  followUps?: string[];
  actions?: ('doctors' | 'pharmacies' | 'medicines')[];
}
interface Exchange {
  requestId: string;
  question: string;
  decision: AssistantDecision;
  answer: Answer;
  sentAt: Date;
}
interface Conversation {
  patientId: string;
  title: string;
  exchanges: Exchange[];
  revision: number;
  titleCustomized?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const exchangeSchema = new Schema<Exchange>({
  requestId: { type: String, required: true },
  question: { type: String, required: true },
  decision: { type: Schema.Types.Mixed, required: true },
  answer: { type: Schema.Types.Mixed, required: true },
  sentAt: { type: Date, required: true },
}, { _id: false });
const conversationSchema = new Schema<Conversation>({
  patientId: { type: String, required: true },
  title: { type: String, required: true },
  exchanges: { type: [exchangeSchema], default: [] },
  revision: { type: Number, default: 0 },
  titleCustomized: { type: Boolean, default: false },
}, { timestamps: true, versionKey: false });
conversationSchema.index({ patientId: 1, updatedAt: -1, _id: -1 });
const titleBody = z.strictObject({ title: z.string().trim().min(1).max(80).optional() });
const renameBody = z.strictObject({ title: z.string().trim().min(1).max(80) });
const messageBody = z.strictObject({ message: z.string().trim().min(1).max(600), requestId: z.uuid() });
const listQuery = z.strictObject({ page: z.coerce.number().int().min(1).max(1_000).default(1) });
const objectId = z.string().regex(/^[a-f\d]{24}$/i);
const pageSize = 20;
const exchangeLimit = 40;
const lookupLimit = 8;
const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Supply only facts relevant to the current intent, rather than prompting the
// model to repeat the entire scope and limitations on every message.
const careFacts = {
  doctors: 'Use Doctors in the navigation. Search by doctor name, practice name or area, and read the approved listing and recorded location.',
  pharmacies: 'Use Pharmacies in the navigation. Search by participating pharmacy name or area, and check its recorded location.',
  medicines: 'Use Medicines in the navigation. Search by medicine brand, generic name or strength. Filter by pharmacy, dosage form and availability; choose Sort by → Unit price: low to high to compare the same product and selling unit. For a dedicated comparison, open Medicine catalog → product details → Compare pharmacy prices and stock. Patients can save comparisons and reopen them from My account.',
  booking: 'Open Doctors, find a verified practice, and choose View availability to browse published consultation hours by date. Sign in as a patient, select a free slot and confirm the appointment. My account → My appointments shows your private booking references and eligible cancellation or rescheduling options before the consultation starts. Fees are paid at the clinic; no online consultation payment is offered. For a clinic visit, My account → Clinic queue shows your own check-in status. Registered walk-ins generate a private one-time check-in code for their doctor. Patients with an appointment show their booking reference at the clinic. The clinic issues queue tokens; position is approximate.',
  pickup: 'Patients can open Pharmacies, choose Order for pickup, browse a participating pharmacy’s offers, add available medicines to a single-pharmacy cart, select a pickup time and submit a pending order. Checkout reserves the units and generates a reference. My orders shows each order’s status as the pharmacy confirms it, prepares it and marks it ready. Patients can cancel from My orders until the order is ready, which releases the reserved units; the pharmacy can also reject an order with a reason. At collection the patient shows the reference, pays at the pharmacy counter, and prescription-only medicines need a valid prescription. Real payment happens at the pharmacy counter. My orders may offer a shurjoPay Sandbox test payment: it is for testing only and no real money is taken.',
  account: 'Patients register and sign in using the patient portal. After sign-in, My account opens the private account summary and Sign out. The theme selector switches between light, dark and system appearance. No password-reset workflow is exposed in the current public pages.',
  providers: 'Doctors and pharmacy operators use their respective portal links on the home page and apply for access. Provider applications must be approved by an administrator before their approved public listings or workspaces are enabled.',
  chat: 'The patient-only Ask Sheba button opens the assistant; New chat starts a different conversation, and Conversation history opens saved chats with rename and delete controls.',

};

function platformFactsFor(topic: AssistantDecision['topic']): string[] {
  switch (topic) {
    case 'doctor': return [careFacts.doctors];
    case 'pharmacy': return [careFacts.pharmacies];
    case 'medicine': return [careFacts.medicines];
    case 'booking': return [careFacts.doctors, careFacts.booking];
    case 'pickup': return [careFacts.medicines, careFacts.pharmacies, careFacts.pickup];
    case 'platform': return [
      'Sheba-Care connects patients with doctors and pharmacies. A patient can ask Sheba to search listings directly or use the website navigation.',
      careFacts.doctors, careFacts.pharmacies, careFacts.medicines, careFacts.account, careFacts.providers, careFacts.chat,
    ];
    default: return [];
  }
}

function contextFor(exchanges: Exchange[]): AssistantContext[] {
  return exchanges.slice(-6)
    .filter(item => item.decision.topic !== 'medical' && !containsPrivateData(item.question) && !containsPrivateData(item.decision.search) && !(item.decision.extraLookups ?? []).some(lookup => containsPrivateData(lookup.search)))
    .slice(-4).map(({ question, decision, answer }) => ({
      question, decision,
      ...(typeof answer.text === 'string' && !containsPrivateData(answer.text) && !isClinicalRequest(answer.text) &&
        { reply: answer.text.slice(0, 800) }),
    }));
}

function actionsFor(topic: AssistantDecision['topic']): NonNullable<Answer['actions']> {
  if (topic === 'doctor' || topic === 'booking') return ['doctors'];
  if (topic === 'pharmacy') return ['pharmacies'];
  if (topic === 'medicine') return ['medicines'];
  if (topic === 'pickup') return ['medicines', 'pharmacies'];
  return [];
}

// Normalize broad database searches without treating category words as brands.
// The model still selects the intent and resolves named follow-ups.
export function normalizeMedicineDecision(question: string, input: AssistantDecision): AssistantDecision {
  if (input.topic === 'medical') return input;
  const q = question.toLowerCase().replace(/[?.!]+$/u, '').trim();
  const explicitGuide = /^(?:how (?:do|can|should|to)|where (?:do|can|should))\b/u.test(q);
  const broadList = /^(?:(?:which|what) medicines? (?:are |is )?(?:(?:currently )?(?:available|listed|in stock)(?: (?:right )?now)?|do you have)|(?:list|show)(?: me)?(?: all)?(?: currently)?(?: available| listed)? medicines?(?: (?:in stock|available|now))?)$/u.test(q);
  const broadCompare = /^compare (?:the )?medicines?(?: (?:unit )?prices?)?$/u.test(q);
  const broadPrices = /^(?:(?:show|list)(?: me)?|what are) (?:the )?medicines? prices?$/u.test(q);
  if (broadList || broadCompare || broadPrices) return { topic: 'medicine', search: '',
    medicineMode: broadCompare ? 'compare' : /available|stock/u.test(q) ? 'available' : 'browse' };
  if (input.topic !== 'medicine') return input;
  const generic = /^(?:all |available |listed )?medicines?(?: (?:unit )?prices?| stock| availability| offers?)?$/iu.test(input.search.trim());
  const search = generic ? '' : input.search;
  const mode = input.medicineMode ?? (explicitGuide && !search ? 'guide' :
    /\b(?:compare|comparison|cheapest|lowest price|price difference)\b/u.test(q) ? 'compare' :
    /\b(?:available|in stock|stock now|availability)\b/u.test(q) ? 'available' : 'browse');
  return { ...input, search, medicineMode: mode };
}

async function collectPublicLookup(lookup: LookupDecision, facts: string[], store: AccountStore, models: InventoryModels): Promise<Answer['records']> {
  const { topic, search } = lookup;
  let records: Answer['records'] = [];
  if (topic === 'medicine') {
    const tokens = search.normalize('NFKC').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
    if (lookup.medicineMode !== 'guide') {
      const patterns = tokens.map(token => `(^|[^\\p{L}\\p{N}\\p{M}])${escapePattern(token)}([^\\p{L}\\p{N}\\p{M}]|$)`);
      const comparison = lookup.medicineMode === 'compare'
        ? await listComparablePublicOffers(models, patterns, lookupLimit / 2) : undefined;
      const offers = comparison?.offers.length ? comparison.offers :
        await listPublicOffers(models, { patterns, limit: lookupLimit + 1, inStockOnly: lookup.medicineMode === 'available' && !search });
      const hasMore = comparison?.offers.length ? comparison.hasMore : offers.length > lookupLimit;
      if (comparison) facts.push(comparison.offers.length
        ? 'This is a direct price comparison of matching products at distinct pharmacies. Each group shows two lowest-priced published offers; availability can differ. State actual pharmacy names and prices.'
        : 'No exact matching product with priced offers at two distinct pharmacies was found for this search. Report any individual published offers shown; do not compare different products as equivalents.');
      if (lookup.medicineMode === 'available' && !search) facts.push('This broad lookup includes only published offers with positive sellable stock. Answer with the actual available medicines and stock counts; if empty, no currently in-stock published offer was found.');
      if (!search) facts.push('The user requested a broad inventory look-up. Answer from the returned rows directly, without requesting a product name or giving navigation steps.');
      records = offers.slice(0, lookupLimit).map(({ pharmacyName, brand, generic, strength, form, packageLabel, sellingUnit, pricePoisha, available }) =>
        ({ kind: 'medicine', pharmacyName, brand, generic, strength, form, packageLabel, sellingUnit, pricePoisha, available }));
      const identity = (record: Answer['records'][number]) =>
        JSON.stringify(['brand', 'generic', 'strength', 'form', 'packageLabel', 'sellingUnit'].map(key => String(record[key]).toLowerCase()));
      records.sort((a, b) => identity(a).localeCompare(identity(b)) || Number(a.pricePoisha) - Number(b.pricePoisha));
      const groups = new Map<string, Answer['records']>();
      for (const record of records) {
        const key = identity(record);
        const group = groups.get(key) ?? [];
        group.push(record);
        groups.set(key, group);
      }
      for (const group of groups.values()) {
        if (group.length < 2 || (!comparison?.offers.length && new Set(group.map(record => record.pharmacyName)).size < 2)) continue;
        for (const record of group) {
          if (record.pricePoisha === group[0].pricePoisha) record.lowestComparable = 1;
        }
      }
      if (records.some(record => record.lowestComparable === 1)) facts.push('For identical medicine identities and selling units among displayed offers, the lowest listed unit price is marked in the cards. It is not necessarily the lowest price outside the displayed results, and a low price does not guarantee stock.');
      facts.push(`The current search returned ${records.length} displayed medicine offers${hasMore ? ' (more may exist)' : ''}. ${records.length ? 'The separate result cards show the exact product, pharmacy, stock and price. Compare only matching strengths, forms, package sizes and selling units; never suggest a substitution.' : 'No matching published offer was found; this does not prove the medicine is unavailable everywhere.'}`);
      if (records.length) {
        const inStock = records.filter(record => Number(record.available) > 0);
        facts.push(`Of the ${records.length} displayed offers, ${inStock.length} currently show stock available. Stock shown is not a reservation.`);
        if (groups.size === 1 && records.some(record => record.lowestComparable === 1)) {
          const prices = records.map(record => Number(record.pricePoisha));
          const lowest = Math.min(...prices);
          const money = (poisha: number) => `BDT ${(poisha / 100).toFixed(2)}`;
          facts.push(`All displayed offers have the same medicine identity, package and selling unit. Among these displayed offers only, prices range from ${money(lowest)} to ${money(Math.max(...prices))} per ${records[0].sellingUnit}. ${records.filter(record => Number(record.pricePoisha) === lowest && Number(record.available) > 0).length ? 'At least one offer at the lowest displayed price currently has stock.' : 'Offers at the lowest displayed price are out of stock.'}`);
        }
      }
    } else facts.push('The user asked for website navigation rather than live inventory results. Explain the actual workflow.');
  } else if (topic === 'doctor' || topic === 'pharmacy') {
    const providers = await listCareDirectory(store, models, topic, search, 1, lookupLimit);
    records = providers.slice(0, lookupLimit).map(({ name, organization, location }) => ({ kind: topic, name, ...(topic === 'doctor' && { organization }), location }));
    facts.push(`The current directory search returned ${records.length} displayed ${topic} listings${providers.length > lookupLimit ? ' (more may exist)' : ''}. ${records.length ? 'The verified cards show the recorded provider names and locations. Do not infer distance, fees, appointment times, specialties or opening hours.' : 'No currently published matching listings were found. The directory can still be opened; suggest a different public name or area where relevant.'}`);
  }
  return records;
}

async function answerQuestion(question: string, decision: AssistantDecision, recent: AssistantContext[], store: AccountStore, models: InventoryModels, compose: ComposeAssistantReply): Promise<Answer> {
  const { topic, search } = decision;
  if (topic === 'medical') {
    return {
      text: 'I can help you find a licensed doctor or pharmacy, but I cannot diagnose conditions, recommend treatments, or advise on medication. Please consult an appropriate healthcare professional. If you believe you need urgent medical attention, contact local emergency services.',
      source: 'Sheba-Care help', records: [], actions: ['doctors', 'pharmacies'],
      followUps: ['How do I find a doctor?', 'How do I find a pharmacy?'],
    };
  }
  const facts = topic === 'medicine' && decision.medicineMode !== 'guide' ? [] : platformFactsFor(topic);
  if ((topic === 'platform' || topic === 'other') && /\b(?:book|appointment|schedule)\b/iu.test(question)) facts.push(careFacts.booking);
  if ((topic === 'platform' || topic === 'other') && /\b(?:cart|checkout|pickup|order|pay|reserve)\b/iu.test(question)) facts.push(careFacts.pickup);
  // A bounded tool plan supports multiple explicitly requested public lookups.
  // The model never receives MongoDB credentials, collection names, private IDs,
  // private account data, or the ability to construct a database query.
  const primary = ['doctor', 'pharmacy', 'medicine'].includes(topic) ? [{ topic: topic as LookupDecision['topic'], search, medicineMode: decision.medicineMode }] : [];
  const lookupPlan = [...primary, ...(decision.extraLookups ?? [])]
    .filter((item, i, all) => !containsPrivateData(item.search) &&
      all.findIndex(other => other.topic === item.topic && other.search === item.search) === i).slice(0, 3);
  const records: Answer['records'] = [];
  for (const lookup of lookupPlan) {
    if (lookup.topic !== 'medicine' || lookup.medicineMode === 'guide') {
      for (const fact of platformFactsFor(lookup.topic)) if (!facts.includes(fact)) facts.push(fact);
    }
    records.push(...await collectPublicLookup(lookup, facts, store, models));
  }
  const publicListings = projectPublicListings(records);
  const { text, followUps } = await compose({
    question, decision, recent, publicFacts: facts,
    ...(publicListings.length > 0 && { publicListings }),
  });
  const actions = [...new Set([...actionsFor(topic), ...lookupPlan.flatMap(item => actionsFor(item.topic))])];
  return {
    text, followUps, generated: true,
    source: lookupPlan.length ? 'Sheba-Care listings' : topic === 'other' ? 'Gemini general knowledge' : 'Sheba-Care help',
    records, actions,
  };
}

function publicExchange({ requestId, question, answer, sentAt }: Exchange) {
  return { requestId, question, answer, sentAt };
}

export async function createAssistantRouter(db: Connection, store: AccountStore, models: InventoryModels, classify: ClassifyAssistantQuestion = classifyWithGemini, compose: ComposeAssistantReply = composeWithGemini) {
  const conversations = db.model('AssistantConversation', conversationSchema, 'assistant_conversations');
  await conversations.createIndexes();

  const router = writeProtectedRouter();
  router.use(async (req, res, next) => {
    const account = await store.findSignedInAccount(req);
    if (!account || account.role !== 'patient') {
      res.status(account ? 403 : 401).json({ message: 'Sign in with a patient account to use the assistant.' });
      return;
    }
    res.locals.patientId = account._id.toString();
    next();
  });

  router.param('conversationId', (_req, res, next, id) => {
    if (!objectId.safeParse(id).success) {
      res.status(400).json({ message: 'Choose a valid conversation ID.' });
      return;
    }
    next();
  });

  router.post('/conversations', async (req, res) => {
    const parsed = titleBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Use a conversation title of up to 80 characters.' });
      return;
    }
    const { _id, title, createdAt, updatedAt } = await conversations.create({
      patientId: res.locals.patientId, title: parsed.data.title ?? 'New conversation', titleCustomized: parsed.data.title !== undefined,
    });
    res.status(201).json({ conversation: { _id, title, createdAt, updatedAt, exchanges: [] } });
  });

  router.get('/conversations', async (req, res) => {
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ message: 'Choose a valid page number.' });
      return;
    }
    const rows = await conversations.find({ patientId: res.locals.patientId })
      .select('title createdAt updatedAt').sort({ updatedAt: -1, _id: -1 })
      .skip((parsed.data.page - 1) * pageSize).limit(pageSize + 1).lean();
    res.json({ conversations: rows.slice(0, pageSize), hasMore: rows.length > pageSize });
  });

  router.get('/conversations/:conversationId', async (req, res) => {
    const item = await conversations.findOne({ _id: req.params.conversationId, patientId: res.locals.patientId })
      .select('title exchanges createdAt updatedAt').lean();
    if (!item) {
      res.status(404).json({ message: 'Conversation not found.' });
      return;
    }
    const { exchanges, ...summary } = item;
    res.json({ conversation: { ...summary, exchanges: exchanges.map(publicExchange) } });
  });

  router.patch('/conversations/:conversationId', async (req, res) => {
    const parsed = renameBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Enter a title of 1–80 characters.' });
      return;
    }
    const item = await conversations.findOneAndUpdate(
      { _id: req.params.conversationId, patientId: res.locals.patientId },
      { $set: { title: parsed.data.title, titleCustomized: true }, $inc: { revision: 1 } },
      { new: true },
    ).select('title createdAt updatedAt').lean();
    if (!item) {
      res.status(404).json({ message: 'Conversation not found.' });
      return;
    }
    res.json({ conversation: item });
  });

  const messageLimit = rateLimit({
    windowMs: 60_000, limit: 12, keyGenerator: (_req, res) => res.locals.patientId,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { message: 'Too many messages. Try again in a minute.' },
  });
  router.post('/conversations/:conversationId/messages', messageLimit, async (req, res) => {
    const parsed = messageBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: 'Enter a message of up to 600 characters and provide a request UUID.' });
      return;
    }
    const owner = { _id: req.params.conversationId, patientId: res.locals.patientId };
    const item = await conversations.findOne(owner).lean();
    if (!item) {
      res.status(404).json({ message: 'Conversation not found.' });
      return;
    }

    const { requestId, message } = parsed.data;
    const previous = item.exchanges.find(exchange => exchange.requestId === requestId);
    if (previous) {
      if (previous.question !== message) {
        res.status(409).json({ message: 'This request ID already belongs to another message.' });
        return;
      }
      res.json({ exchange: publicExchange(previous), replayed: true });
      return;
    }
    if (item.exchanges.length >= exchangeLimit) {
      res.status(409).json({ message: 'This conversation is full. Start a new conversation.' });
      return;
    }

    if (containsPrivateData(message)) {
      res.status(422).json({ message: 'Please remove personal, authentication or medical details before sending your question.' });
      return;
    }
    const recent = contextFor(item.exchanges);
    const previousDecision = recent.at(-1)?.decision;
    const decision: AssistantDecision = isClinicalRequest(message) ? { topic: 'medical', search: '' } : normalizeMedicineDecision(message, await classify(message, previousDecision, recent));
    const answer = await answerQuestion(message, decision, recent, store, models, compose);
    const exchange = { requestId, question: message, answer, decision, sentAt: new Date() };
    const titleText = message.replace(/\s+/g, ' ').trim();
    const suggestedTitle = decision.topic === 'medical' ? 'Healthcare guidance' : titleText.length > 65 ? `${titleText.slice(0, 64)}…` : titleText;
    const saved = await conversations.updateOne({ ...owner, revision: item.revision }, {
      $push: { exchanges: exchange }, $inc: { revision: 1 },
      ...(item.exchanges.length === 0 && !item.titleCustomized && item.title === 'New conversation' && { $set: { title: suggestedTitle } }),
    });
    if (!saved.matchedCount) {
      res.status(409).json({ message: 'The conversation changed. Reload and retry using the same request ID.' });
      return;
    }
    res.status(201).json({ exchange: publicExchange(exchange), replayed: false });
  });

  router.delete('/conversations/:conversationId', async (req, res) => {
    const result = await conversations.deleteOne({ _id: req.params.conversationId, patientId: res.locals.patientId });
    if (!result.deletedCount) {
      res.status(404).json({ message: 'Conversation not found.' });
      return;
    }
    res.status(204).end();
  });

  router.use((error: unknown, req: Parameters<typeof handleServiceError>[1], res: Parameters<typeof handleServiceError>[2], next: Parameters<typeof handleServiceError>[3]) => {
    if (error instanceof AssistantUnavailable) {
      const failure = assistantFailureResponse(error);
      res.status(failure.status).json({ code: failure.code, message: failure.message });
      return;
    }
    handleServiceError(error, req, res, next);
  });
  return router;
}
