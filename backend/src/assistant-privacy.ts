// The assistant accepts nonclinical conversation and public directory searches.
// Reject common personal-data patterns before anything reaches the provider.
const privatePatterns = [
  /\b(?:AIza[0-9A-Za-z_-]{30,}|sk-[0-9A-Za-z_-]{20,})\b/u,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/iu,
  /(?:\+?88[\s-]?)?01[3-9](?:[\s().-]*\d){8}\b/u,
  /(?:\d[\s().-]*){10,}/u,
  /\b[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\b/iu,
  /\b(?:password|passcode|otp|pin code|api key|national id|nid|passport|birth certificate|date of birth|dob|medical record|patient id|order id|booking id|card number|bank account|prescription number)\s*(?:=|:|is\b)\s*\S+/iu,
  /\b(?:my|our)\s+(?:full name|name is|email|phone|mobile|address|house|location is|birthday|symptoms|diagnosis|prescription|medical history|test result|blood pressure|blood sugar|medication|health condition|medical record|patient id|bank account|card number)\b/iu,
  /\b(?:i have|i am having|i suffer from|i was diagnosed|i take|i am taking|i feel|my child has|my mother has|my father has)\b(?!\s+(?:a question|a few questions|some questions|a suggestion|an idea|a problem with (?:the website|the app|Sheba-Care)|confused about (?:the website|the app|Sheba-Care))\b)/iu,
  /(?:জাতীয় পরিচয়|জাতীয় পরিচয়|জন্ম তারিখ|পাসওয়ার্ড|পাসওয়ার্ড|আমার ঠিকানা|আমার ফোন|আমার নাম|আমার রোগ|আমার উপসর্গ)/u,
];

export function containsPrivateData(text: string) {
  const normalized = text.normalize('NFKC').replace(/[০-৯]/g, digit => String(digit.charCodeAt(0) - 0x09e6));
  return privatePatterns.some(pattern => pattern.test(normalized));
}

// Obvious clinical requests do not need to leave the server for classification.
// Ambiguous requests are still evaluated by the intent classifier.
export function isClinicalRequest(text: string) {
  const normalized = text.normalize('NFKC');
  return /\b(?:diagnos(?:e|is|ing)|dosage|side effects?|drug interactions?|how much (?:should|can) (?:i|we) take|what (?:medicine|drug) (?:should|can) (?:i|we) take|(?:medicine|drug|treatment|remedy) for (?:headache|fever|pain|cough|infection)|(?:can|should) i (?:take|use|stop|combine)|am i (?:sick|pregnant)|chest pain|difficulty breathing|suicid(?:e|al))\b/iu.test(normalized)
    || /(?:রোগ নির্ণয়|রোগ নির্ণয়|ওষুধের ডোজ|পার্শ্বপ্রতিক্রিয়া|পার্শ্বপ্রতিক্রিয়া|কোন ওষুধ খা|কতটুকু ওষুধ|শ্বাসকষ্ট)/u.test(normalized);
}
