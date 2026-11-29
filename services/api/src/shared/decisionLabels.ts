export function formatHumanDecisionLabel(decision: string, isBengali: boolean): string {
  const d = (decision || '').toUpperCase();
  if (isBengali) {
    if (d === 'MOVE_INDOORS' || d === 'CANCEL') return 'ইনডোরে স্থানান্তর (বাইরে কার্যক্রম বন্ধ)';
    if (d === 'MODIFY' || d === 'RESTRICTED') return 'সীমিত ও সতর্কতামূলক কার্যক্রম';
    if (d === 'PROCEED_WITH_PRECAUTIONS') return 'সতর্কতাসহ বহিরাঙ্গন কার্যক্রম অনুমোদিত';
    if (d === 'UNKNOWN') return 'তথ্য অপ্রাপ্য (নিরাপত্তা যাচাই প্রয়োজন)';
    return 'স্বাভাবিক ও নিরাপদ কার্যক্রম';
  }
  if (d === 'MOVE_INDOORS' || d === 'CANCEL') return 'Move Indoors (Outdoor Activity Suspended)';
  if (d === 'MODIFY' || d === 'RESTRICTED') return 'Modified Activity with Limits';
  if (d === 'PROCEED_WITH_PRECAUTIONS') return 'Proceed with Precautions';
  if (d === 'UNKNOWN') return 'Data Unavailable (Verification Required)';
  return 'Safe for Normal Outdoor Activity';
}

export function sanitizeRawDecisionCodesInText(text: string, isBengali: boolean): string {
  if (!text) return text;
  let out = text.replace(/\bNORMAL\b/g, isBengali ? 'স্বাভাবিক (নিরাপদ)' : 'Safe for normal activity');
  out = out.replace(/triggers\s+MOVE_INDOORS/gi, isBengali ? 'কারণে ইনডোরে স্থানান্তর প্রয়োজন' : 'requires moving indoors');
  out = out.replace(/triggers\s+MODIFY/gi, isBengali ? 'কারণে সীমিত কার্যক্রম প্রয়োজন' : 'requires modified activity');
  out = out.replace(/triggers\s+PROCEED_WITH_PRECAUTIONS/gi, isBengali ? 'কারণে সতর্কতাসহ কার্যক্রম অনুমোদিত' : 'requires precautions');
  out = out.replace(/triggers\s+PROCEED/gi, isBengali ? 'কারণে স্বাভাবিক কার্যক্রম নিরাপদ' : 'allows normal outdoor activity');
  out = out.replace(/\(MOVE_INDOORS\)/g, '');
  out = out.replace(/\(MODIFY\)/g, '');
  out = out.replace(/\(PROCEED_WITH_PRECAUTIONS\)/g, '');
  out = out.replace(/\(PROCEED\)/g, '');
  out = out.replace(/\(vigorous তীব্রতা\)/gi, '(ভারী তীব্রতা)');
  out = out.replace(/\(moderate তীব্রতা\)/gi, '(মাঝারি তীব্রতা)');
  out = out.replace(/\(light তীব্রতা\)/gi, '(হালকা তীব্রতা)');
  if (!isBengali) {
    out = out.replace(/\bMOVE_INDOORS\b/g, 'Move Indoors (Outdoor Activity Suspended)');
    out = out.replace(/\bMODIFY\b/g, 'Modified Activity with Limits');
    out = out.replace(/\bPROCEED_WITH_PRECAUTIONS\b/g, 'Proceed with Precautions');
    out = out.replace(/\bPROCEED\b/g, 'Safe for Normal Outdoor Activity');
  } else {
    out = out.replace(/\bMOVE_INDOORS\b/g, 'ইনডোরে স্থানান্তর');
    out = out.replace(/\bMODIFY\b/g, 'সীমিত ও সতর্কতামূলক কার্যক্রম');
    out = out.replace(/\bPROCEED_WITH_PRECAUTIONS\b/g, 'সতর্কতাসহ বহিরাঙ্গন কার্যক্রম');
    out = out.replace(/\bPROCEED\b/g, 'স্বাভাবিক ও নিরাপদ কার্যক্রম');
  }
  return out;
}
