import type {
  DocumentRecord,
  EvidenceRelationship,
  ExtractedField,
  ProductionBatch,
  QuantityStageMetric,
  ReconciliationFinding,
  VerificationSummary,
} from './types.ts';

export const RECONCILIATION_LOGIC_VERSION = 'prod-qty-v3';

export const STAGE_ORDER: Array<{
  key: 'invoice' | 'grn' | 'jobwork' | 'production' | 'quality' | 'delivery';
  label: string;
  categories: DocumentRecord['category'][];
}> = [
  { key: 'invoice', label: 'Supplier Invoice', categories: ['supplier_invoice', 'purchase_invoice'] },
  { key: 'grn', label: 'Goods Receipt Note', categories: ['goods_receipt_note'] },
  { key: 'jobwork', label: 'Job-Work Slip', categories: ['job_work_slip'] },
  { key: 'production', label: 'Production Register', categories: ['production_register'] },
  { key: 'quality', label: 'Quality Inspection', categories: ['quality_inspection_report'] },
  { key: 'delivery', label: 'Delivery Challan', categories: ['delivery_challan'] },
];

export interface ResolvedDocumentQuantities {
  // Primary scalar quantity used for non-production stages
  quantity: number | null;
  unit: string;
  // Semantic production fields (strictly separated)
  inputQuantity: number | null;
  inputUnit: string;
  finishedOutputQuantity: number | null;
  finishedOutputUnit: string;
  finishedOutputCount: number | null;
  finishedOutputCountUnit: string;
  nominalUnitWeight: number | null;
  processBalanceQuantity: number | null;
  processBalanceUnit: string;
  processBalanceDerived: boolean;
  // Dispatch piece count
  dispatchedCount: number | null;
  dispatchedCountUnit: string;
  // Quality Inspection piece counts & weights (strictly separated; never substitute accepted for presented)
  inspectedCount: number | null;
  acceptedCount: number | null;
  heldCount: number | null;
  qcCountUnit: string;
  inspectedWeight: number | null;
  acceptedWeight: number | null;
  heldWeight: number | null;
  qcWeightUnit: string;
  qcWeightIsNominal: boolean;
  qcDispositionNote?: string;
  // Ambiguity safeguard — never silently substitute input quantity for finished output
  quantityMappingNeedsReview: boolean;
  quantityMappingNote?: string;
}

function fieldEffectiveValue(field: ExtractedField): string {
  const raw = field.correctedValue !== undefined && field.correctedValue !== '' ? field.correctedValue : field.originalValue;
  return (raw || '').trim();
}

function parseNumericAndUnit(raw: string): { value: number; unit?: string } | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, '').trim();
  const m = /(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)?/.exec(cleaned);
  if (!m) return null;
  const num = Number.parseFloat(m[1]);
  if (Number.isNaN(num)) return null;
  const rawUnit = m[2]?.toLowerCase();
  const normalizedUnit =
    rawUnit === 'pieces' || rawUnit === 'piece' || rawUnit === 'pc' || rawUnit === 'nos' || rawUnit === 'units'
      ? rawUnit === 'nos'
        ? 'nos'
        : 'pcs'
      : rawUnit;
  return { value: num, unit: normalizedUnit };
}

function normalizeToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isCountUnit(unit?: string): boolean {
  if (!unit) return false;
  return /^(pcs|pc|piece|pieces|nos|no|unit|units|ea|each)$/i.test(unit.trim());
}

function extractUnitFromHeader(header: string): string | undefined {
  const m = /\((kg|g|gm|gms|mt|t|ton|tons|tonne|tonnes|ltr|l|pcs|pc|pieces|nos|units)\)/i.exec(header);
  if (m) {
    const u = m[1].toLowerCase();
    if (u === 'gm' || u === 'gms') return 'g';
    if (u === 'pc' || u === 'pieces' || u === 'units') return 'pcs';
    return u;
  }
  if (/\b(pcs|pieces|nos|units)\b/i.test(header)) return 'pcs';
  if (/\b(kg|kilogram|kilograms)\b/i.test(header)) return 'kg';
  return undefined;
}

function splitCsvRow(line: string): string[] {
  const out: string[] = [];
  let curr = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        curr += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(curr.trim());
      curr = '';
    } else {
      curr += ch;
    }
  }
  out.push(curr.trim());
  return out;
}

interface ParsedCsvEntry {
  headers: string[];
  values: string[];
}

function extractCsvEntries(parsedText?: string): ParsedCsvEntry[] {
  if (!parsedText) return [];
  const entries: ParsedCsvEntry[] = [];
  const lines = parsedText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^Sheet:\s*/i.test(l));

  if (lines.length < 2) return [];

  // Look for header row + matching data rows (handles both horizontal table and key-value vertical sheets)
  for (let i = 0; i < lines.length; i++) {
    const row = splitCsvRow(lines[i]);
    if (row.length >= 2 && row.some((c) => /register|batch|input|finished|output|weight|qty|quantity|balance|piece|unit/i.test(c))) {
      // If vertical key-value table (2 columns, first looks like label and second is numeric)
      if (row.length === 2 && !/\d/.test(row[0]) && /\d/.test(row[1])) {
        const kvHeaders: string[] = [];
        const kvValues: string[] = [];
        for (let j = i; j < lines.length; j++) {
          const kv = splitCsvRow(lines[j]);
          if (kv.length >= 2 && kv[0]) {
            kvHeaders.push(kv[0]);
            kvValues.push(kv[1]);
          }
        }
        if (kvHeaders.length > 0) entries.push({ headers: kvHeaders, values: kvValues });
        break;
      }
      // Horizontal table
      if (i + 1 < lines.length) {
        for (let j = i + 1; j < lines.length; j++) {
          const vals = splitCsvRow(lines[j]);
          if (vals.length >= 2) {
            entries.push({ headers: row, values: vals });
          }
        }
        break;
      }
    }
  }
  return entries;
}

function findFieldMatch(
  fields: ExtractedField[],
  predicate: (normKey: string, normLabel: string, rawLabel: string) => boolean
): ExtractedField | undefined {
  return fields.find((f) => {
    const val = fieldEffectiveValue(f);
    if (!val) return false;
    return predicate(normalizeToken(f.key), normalizeToken(f.label), f.label.toLowerCase());
  });
}

function isInputFieldMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(output|finished|balance|nominal|ref|reference|number|slip|date|operator|machine)/.test(combined)) return false;
  return /(inputqty|inputquantity|inputweight|inputmaterial|materialissued|rawmaterialinput|productioninput|issuedweight|issuedqty|issuedquantity)/.test(
    combined
  );
}

function isFinishedOutputWeightMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(input|balance|nominal|piece|pieces|pcs|count|units|number|date|ref|reference|remarks)/.test(combined)) return false;
  return /(finishedoutput|finishedweight|finishedqty|finishedquantity|productionoutput|outputweight|outputqty|outputquantity|finishedproduction)/.test(
    combined
  );
}

function isFinishedCountMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(weight|nominal|balance|input|\bkg\b|kilogram|date|ref|reference)/.test(combined)) return false;
  return /(piececount|finishedoutputcount|finishedcount|finishedpieces|finishedunits|outputcount|outputpieces|outputunits|dispatchcount|dispatchedcount|dispatchedpieces|dispatchedunits)/.test(
    combined
  );
}

function isNominalUnitWeightMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  return /(nominalunitweight|unitweight|weightperpiece|weightperunit|nominalweight)/.test(combined);
}

function isProcessBalanceMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(piece|pieces|pcs|count|nominal|date|ref|reference)/.test(combined)) return false;
  return /(processbalance|inprocessbalance|productionbalance|materialbalance|pendingbalance|weightbalance)/.test(combined);
}

function isQcPresentedMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(weight|\bkg\b|kilogram|date|ref|reference|accepted|passed|cleared|held|retained|rework|sample)/.test(combined)) return false;
  return /(inspectedcount|presentedcount|qtypresented|piecespresented|unitspresented|presentedqty|presented|lotsize|inspectedqty|piecesinspected|unitsinspected|inspectedpieces|totalpresented|totalpiecesinspected|totalinspected)/.test(combined);
}

function isQcAcceptedMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(weight|\bkg\b|kilogram|date|ref|reference|held|retained|rework|notaccepted|unaccepted)/.test(combined)) return false;
  return /(acceptedcount|qtyaccepted|piecesaccepted|unitsaccepted|acceptedpieces|acceptedunits|acceptedqty|accepted|passedcount|piecespassed|passedqty|clearedcount|piecescleared|okqty|okpieces)/.test(combined);
}

function isQcHeldMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(weight|\bkg\b|kilogram|date|ref|reference|accepted|passed|cleared)/.test(combined)) return false;
  return /(heldcount|qtyheld|piecesheld|unitsheld|heldpieces|heldunits|heldqty|reworkcount|piecesrework|retainedcount|retainedpieces|heldforrework|quarantined|held)/.test(combined);
}

function isQcPresentedWeightMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(accepted|passed|cleared|held|retained|rework|unitweight|nominalunit|date|ref|reference)/.test(combined)) return false;
  return /(inspectedweight|presentedweight|inspectedwt|presentedwt|presentedkg|inspectedkg|totalpresentedweight|presentednominal)/.test(combined);
}

function isQcAcceptedWeightMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(held|retained|rework|presented|inspected|unitweight|nominalunit|date|ref|reference)/.test(combined)) return false;
  return /(acceptedweight|acceptedwt|acceptedkg|clearedweight|passedweight|acceptednominal)/.test(combined);
}

function isQcHeldWeightMatcher(normKey: string, normLabel: string): boolean {
  const combined = `${normKey} ${normLabel}`;
  if (/(accepted|passed|cleared|presented|inspected|unitweight|nominalunit|date|ref|reference)/.test(combined)) return false;
  return /(heldweight|heldwt|heldkg|reworkweight|retainedweight|heldnominal)/.test(combined);
}

function matchHeaderColumn(
  entries: ParsedCsvEntry[],
  matcher: (normHeader: string, rawHeader: string) => boolean
): { value: number; unit?: string; header: string } | null {
  for (const entry of entries) {
    for (let i = 0; i < entry.headers.length; i++) {
      const h = entry.headers[i] || '';
      const rawVal = entry.values[i] || '';
      if (!rawVal) continue;
      if (matcher(normalizeToken(h), h.toLowerCase())) {
        const parsed = parseNumericAndUnit(rawVal);
        if (parsed !== null) {
          return {
            value: parsed.value,
            unit: parsed.unit || extractUnitFromHeader(h),
            header: h,
          };
        }
      }
    }
  }
  return null;
}

function extractCountFromText(text: string, hintRegex?: RegExp): { value: number; unit: string } | null {
  if (!text) return null;
  if (hintRegex) {
    const hm = hintRegex.exec(text);
    if (hm) {
      const v = Number.parseFloat(hm[1].replace(/,/g, ''));
      if (!Number.isNaN(v)) return { value: v, unit: 'pcs' };
    }
  }
  const m = /(\d+(?:\.\d+)?)\s*(pcs|pieces|piece|nos|units)\b/i.exec(text);
  if (!m) return null;
  const v = Number.parseFloat(m[1]);
  if (Number.isNaN(v)) return null;
  return { value: v, unit: m[2].toLowerCase() === 'nos' ? 'nos' : 'pcs' };
}

function extractWeightFromLabelledText(text: string, labelPattern: RegExp): { value: number; unit?: string } | null {
  if (!text) return null;
  const m = labelPattern.exec(text);
  if (!m) return null;
  const v = Number.parseFloat(m[1].replace(/,/g, ''));
  if (Number.isNaN(v)) return null;
  return { value: v, unit: m[2]?.toLowerCase() };
}

function extractNeutralReason(text?: string): string | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (lower.includes('dimensional rework')) return 'Held for dimensional rework noted on source record.';
  if (lower.includes('rework')) return 'Pending rework clearance noted on source record.';
  if (lower.includes('retained in stores') || lower.includes('rack b') || lower.includes('remaining bar stock')) {
    return 'Material noted as retained in stores pending verification.';
  }
  if (lower.includes('supervisor reconciliation') || lower.includes('pending supervisor')) {
    return 'Pending supervisor reconciliation noted on source record.';
  }
  if (lower.includes('sample') || lower.includes('reference')) {
    return 'Pieces noted as retained for reference/sample pending confirmation.';
  }
  return undefined;
}

function extractQcDispositionText(text?: string): string | undefined {
  if (!text) return undefined;
  const lower = text.toLowerCase();
  if (lower.includes('dimensional rework')) return 'dimensional rework';
  if (lower.includes('rework')) return 'rework clearance';
  if (lower.includes('dimensional check') || lower.includes('dimensional review')) return 'dimensional review';
  if (lower.includes('visual inspection')) return 'visual review';
  if (lower.includes('hold') || lower.includes('held')) return 'hold pending supervisor review';
  return undefined;
}

/**
 * Dynamically extracts semantic production and dispatch quantities from structured document properties,
 * AI-extracted fields, spreadsheet CSV/XLSX text, and clearly labelled remarks.
 *
 * CRITICAL SAFEGUARD:
 * On a Production Register, this NEVER silently substitutes input quantity for finished output quantity.
 */
export function resolveDocumentQuantities(doc: DocumentRecord): ResolvedDocumentQuantities {
  const fields = doc.fields || [];
  const csvEntries = extractCsvEntries(doc.parsedText);
  const textBlob = [doc.remarks, doc.aiSummary, doc.materialDescription].filter(Boolean).join(' | ');
  const defaultUnit = doc.unit && !isCountUnit(doc.unit) ? doc.unit : 'kg';

  if (doc.category === 'production_register') {
    // 1. Input material issued / production input
    let inputQuantity: number | null =
      typeof doc.inputQuantity === 'number' && !Number.isNaN(doc.inputQuantity) ? doc.inputQuantity : null;
    let inputUnit = doc.inputUnit || defaultUnit;

    if (inputQuantity === null) {
      const f = findFieldMatch(fields, (nk, nl) => isInputFieldMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          inputQuantity = parsed.value;
          if (parsed.unit) inputUnit = parsed.unit;
          else if (extractUnitFromHeader(f.label)) inputUnit = extractUnitFromHeader(f.label)!;
        }
      }
    }
    if (inputQuantity === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isInputFieldMatcher(nh, nh));
      if (col && !isCountUnit(col.unit)) {
        inputQuantity = col.value;
        if (col.unit) inputUnit = col.unit;
      }
    }
    if (inputQuantity === null) {
      const txt = extractWeightFromLabelledText(
        textBlob,
        /(?:input\s+(?:material\s+issued|material|qty|quantity|weight)|raw\s+material\s+input|production\s+input)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(kg|g|mt|t|ltr|l)?/i
      );
      if (txt) {
        inputQuantity = txt.value;
        if (txt.unit) inputUnit = txt.unit;
      }
    }

    // 2. Finished production output weight/quantity
    let finishedOutputQuantity: number | null =
      typeof doc.finishedOutputQuantity === 'number' && !Number.isNaN(doc.finishedOutputQuantity)
        ? doc.finishedOutputQuantity
        : null;
    let finishedOutputUnit = doc.finishedOutputUnit || defaultUnit;

    if (finishedOutputQuantity === null) {
      const f = findFieldMatch(fields, (nk, nl) => isFinishedOutputWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          finishedOutputQuantity = parsed.value;
          if (parsed.unit) finishedOutputUnit = parsed.unit;
          else if (extractUnitFromHeader(f.label)) finishedOutputUnit = extractUnitFromHeader(f.label)!;
        }
      }
    }
    if (finishedOutputQuantity === null) {
      const col = matchHeaderColumn(csvEntries, (nh, rh) => {
        if (isCountUnit(extractUnitFromHeader(rh))) return false;
        return isFinishedOutputWeightMatcher(nh, nh);
      });
      if (col && !isCountUnit(col.unit)) {
        finishedOutputQuantity = col.value;
        if (col.unit) finishedOutputUnit = col.unit;
      }
    }
    if (finishedOutputQuantity === null) {
      const txt = extractWeightFromLabelledText(
        textBlob,
        /(?:finished\s+(?:production\s+output|output|weight|qty|quantity)|net\s+output\s+weight|output\s+weight)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(kg|g|mt|t|ltr|l)/i
      );
      if (txt) {
        finishedOutputQuantity = txt.value;
        if (txt.unit) finishedOutputUnit = txt.unit;
      }
    }

    // 3. Finished output piece count
    let finishedOutputCount: number | null =
      typeof doc.finishedOutputCount === 'number' && !Number.isNaN(doc.finishedOutputCount)
        ? doc.finishedOutputCount
        : null;
    let finishedOutputCountUnit = doc.finishedOutputCountUnit || 'pcs';

    if (finishedOutputCount === null) {
      const f = findFieldMatch(fields, (nk, nl) => isFinishedCountMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) {
          finishedOutputCount = parsed.value;
          finishedOutputCountUnit = parsed.unit && isCountUnit(parsed.unit) ? parsed.unit : 'pcs';
        }
      }
    }
    if (finishedOutputCount === null) {
      const col = matchHeaderColumn(csvEntries, (nh, rh) => {
        if (isFinishedCountMatcher(nh, nh)) return true;
        return /(finished|output)/.test(nh) && Boolean(isCountUnit(extractUnitFromHeader(rh)));
      });
      if (col) {
        finishedOutputCount = col.value;
        finishedOutputCountUnit = col.unit && isCountUnit(col.unit) ? col.unit : 'pcs';
      }
    }
    if (finishedOutputCount === null) {
      const cnt = extractCountFromText(
        textBlob,
        /(?:finished\s+(?:units|pieces|count)|output\s+(?:units|pieces|count))\s*[:=-]?\s*(\d+(?:\.\d+)?)/i
      );
      if (cnt) {
        finishedOutputCount = cnt.value;
        finishedOutputCountUnit = cnt.unit;
      }
    }

    // 4. Nominal unit weight
    let nominalUnitWeight: number | null =
      typeof doc.nominalUnitWeight === 'number' && !Number.isNaN(doc.nominalUnitWeight)
        ? doc.nominalUnitWeight
        : null;

    if (nominalUnitWeight === null) {
      const f = findFieldMatch(fields, (nk, nl) => isNominalUnitWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) nominalUnitWeight = parsed.value;
      }
    }
    if (nominalUnitWeight === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isNominalUnitWeightMatcher(nh, nh));
      if (col) nominalUnitWeight = col.value;
    }
    if (nominalUnitWeight === null) {
      const m =
        /(?:nominal\s+unit\s+weight|unit\s+weight)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*kg/i.exec(textBlob) ||
        /(\d+(?:\.\d+)?)\s*kg\s*(?:per|\/)\s*(?:piece|pc|unit)/i.exec(textBlob);
      if (m) {
        const val = Number.parseFloat(m[1]);
        if (!Number.isNaN(val)) nominalUnitWeight = val;
      }
    }

    // 5. Safe check on legacy `doc.quantity` — NEVER substitute inputQuantity as finishedOutputQuantity
    let quantityMappingNeedsReview = Boolean(doc.quantityMappingNeedsReview);
    let quantityMappingNote = doc.quantityMappingNote;

    const primaryQtyField = fields.find((f) => normalizeToken(f.key) === 'quantity');
    const primaryQtyLabel = (primaryQtyField?.label || '').toLowerCase();

    if (finishedOutputQuantity === null && typeof doc.quantity === 'number' && !Number.isNaN(doc.quantity)) {
      const matchesInput = inputQuantity !== null && Math.abs(doc.quantity - inputQuantity) < 0.0001;
      const labelSaysInput = /(input|issued|raw material)/.test(primaryQtyLabel);
      const labelSaysFinished = /(finished|output)/.test(primaryQtyLabel);

      if (labelSaysFinished && !matchesInput) {
        finishedOutputQuantity = doc.quantity;
        finishedOutputUnit = doc.unit || defaultUnit;
      } else if (labelSaysInput || matchesInput) {
        if (inputQuantity === null) {
          inputQuantity = doc.quantity;
          inputUnit = doc.unit || defaultUnit;
        }
        quantityMappingNeedsReview = true;
        quantityMappingNote =
          'Production register records input quantity only — finished production output could not be confidently identified. Human review required before comparing to Delivery Challan.';
      } else if (inputQuantity === null) {
        // Ambiguous scalar quantity with neither explicit input nor finished-output label
        quantityMappingNeedsReview = true;
        quantityMappingNote =
          `Ambiguous production quantity (${doc.quantity} ${defaultUnit}) — confirm whether this represents raw material input or finished production output.`;
      }
    }

    if (inputQuantity !== null && finishedOutputQuantity === null && !quantityMappingNote) {
      quantityMappingNeedsReview = true;
      quantityMappingNote =
        'Finished production output quantity could not be confidently identified on this production register. Input quantity will NOT be substituted for dispatch comparison — please review manually.';
    }

    // 6. Process balance (explicit or neutrally derived from input - finished output)
    let processBalanceQuantity: number | null =
      typeof doc.processBalanceQuantity === 'number' && !Number.isNaN(doc.processBalanceQuantity)
        ? doc.processBalanceQuantity
        : null;
    let processBalanceUnit = doc.processBalanceUnit || finishedOutputUnit || inputUnit || defaultUnit;
    let processBalanceDerived = false;

    if (processBalanceQuantity === null) {
      const f = findFieldMatch(fields, (nk, nl) => isProcessBalanceMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          processBalanceQuantity = parsed.value;
          if (parsed.unit) processBalanceUnit = parsed.unit;
        }
      }
    }
    if (processBalanceQuantity === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isProcessBalanceMatcher(nh, nh));
      if (col && !isCountUnit(col.unit)) {
        processBalanceQuantity = col.value;
        if (col.unit) processBalanceUnit = col.unit;
      }
    }
    if (processBalanceQuantity === null) {
      const txt = extractWeightFromLabelledText(
        textBlob,
        /(?:process\s+balance|in-process\s+balance|balance\s+pending)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(kg|g|mt|t|ltr|l)?/i
      );
      if (txt) {
        processBalanceQuantity = txt.value;
        if (txt.unit) processBalanceUnit = txt.unit;
      }
    }
    if (
      processBalanceQuantity === null &&
      inputQuantity !== null &&
      finishedOutputQuantity !== null &&
      inputUnit.toLowerCase() === finishedOutputUnit.toLowerCase()
    ) {
      const diff = Number((inputQuantity - finishedOutputQuantity).toFixed(2));
      if (diff !== 0) {
        processBalanceQuantity = diff;
        processBalanceUnit = finishedOutputUnit;
        processBalanceDerived = true;
      }
    }

    return {
      quantity: finishedOutputQuantity,
      unit: finishedOutputUnit,
      inputQuantity,
      inputUnit,
      finishedOutputQuantity,
      finishedOutputUnit,
      finishedOutputCount,
      finishedOutputCountUnit,
      nominalUnitWeight,
      processBalanceQuantity,
      processBalanceUnit,
      processBalanceDerived,
      dispatchedCount: null,
      dispatchedCountUnit: 'pcs',
      inspectedCount: null,
      acceptedCount: null,
      heldCount: null,
      qcCountUnit: 'pcs',
      inspectedWeight: null,
      acceptedWeight: null,
      heldWeight: null,
      qcWeightUnit: finishedOutputUnit,
      qcWeightIsNominal: false,
      quantityMappingNeedsReview,
      quantityMappingNote,
    };
  }

  // Quality Inspection Report semantic piece counts (presented, accepted, held for rework/review)
  if (doc.category === 'quality_inspection_report') {
    const qty = typeof doc.quantity === 'number' && !Number.isNaN(doc.quantity) ? doc.quantity : null;
    const unit = doc.unit || 'kg';
    const qcText = [doc.remarks, doc.aiSummary, doc.materialDescription, doc.parsedText].filter(Boolean).join(' | ');
    const qcUnit = doc.qcCountUnit || 'pcs';

    let inspectedCount: number | null =
      typeof doc.inspectedCount === 'number' && !Number.isNaN(doc.inspectedCount) ? doc.inspectedCount : null;
    let acceptedCount: number | null =
      typeof doc.acceptedCount === 'number' && !Number.isNaN(doc.acceptedCount) ? doc.acceptedCount : null;
    let heldCount: number | null =
      typeof doc.heldCount === 'number' && !Number.isNaN(doc.heldCount) ? doc.heldCount : null;

    if (inspectedCount === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcPresentedMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) inspectedCount = parsed.value;
      }
    }
    if (inspectedCount === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcPresentedMatcher(nh, nh));
      if (col) inspectedCount = col.value;
    }
    if (inspectedCount === null) {
      const m =
        /(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?\s*(?:presented|inspected\s+total|submitted\s+for\s+inspection)/i.exec(qcText) ||
        /(?:presented|qty\s+presented|pieces\s+presented|total\s+inspected|lot\s+size|inspected\s+qty|inspected)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?/i.exec(qcText);
      if (m) {
        const val = Number.parseFloat(m[1]);
        if (!Number.isNaN(val)) inspectedCount = val;
      }
    }

    if (acceptedCount === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcAcceptedMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) acceptedCount = parsed.value;
      }
    }
    if (acceptedCount === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcAcceptedMatcher(nh, nh));
      if (col) acceptedCount = col.value;
    }
    if (acceptedCount === null) {
      const m =
        /(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?\s*(?:accepted|passed|cleared)/i.exec(qcText) ||
        /(?:accepted|passed|cleared|ok\s+qty)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?/i.exec(qcText);
      if (m) {
        const val = Number.parseFloat(m[1]);
        if (!Number.isNaN(val)) acceptedCount = val;
      }
    }

    if (heldCount === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcHeldMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) heldCount = parsed.value;
      }
    }
    if (heldCount === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcHeldMatcher(nh, nh));
      if (col) heldCount = col.value;
    }
    if (heldCount === null) {
      const m =
        /(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?\s*(?:held|retained|quarantined|on\s+hold|for\s+(?:dimensional\s+)?rework)/i.exec(qcText) ||
        /(?:held|retained|on\s+hold|rework\s+qty|quarantined)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*(?:pcs|pieces|piece|nos|units)?/i.exec(qcText);
      if (m) {
        const val = Number.parseFloat(m[1]);
        if (!Number.isNaN(val)) heldCount = val;
      }
    }

    // Backfill count consistency neutrally if two of three are present
    if (heldCount === null && inspectedCount !== null && acceptedCount !== null && inspectedCount >= acceptedCount) {
      heldCount = Number((inspectedCount - acceptedCount).toFixed(2));
    } else if (inspectedCount === null && acceptedCount !== null && heldCount !== null) {
      inspectedCount = Number((acceptedCount + heldCount).toFixed(2));
    } else if (acceptedCount === null && inspectedCount !== null && heldCount !== null && inspectedCount >= heldCount) {
      acceptedCount = Number((inspectedCount - heldCount).toFixed(2));
    }

    const qcDispositionNote =
      doc.qcDispositionNote ||
      (heldCount !== null && heldCount > 0 ? extractQcDispositionText(qcText) || 'held pending review' : undefined);

    // Separate semantic QC weights (presented, accepted, held) — NEVER substitute accepted weight for presented weight!
    let qcWeightUnit = doc.qcWeightUnit || (!isCountUnit(unit) ? unit : 'kg');
    let qcWeightIsNominal = Boolean(doc.qcWeightIsNominal);
    let nominalUnitWeight: number | null =
      typeof doc.nominalUnitWeight === 'number' && !Number.isNaN(doc.nominalUnitWeight) ? doc.nominalUnitWeight : null;
    if (nominalUnitWeight === null) {
      const f = findFieldMatch(fields, (nk, nl) => isNominalUnitWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null) nominalUnitWeight = parsed.value;
      }
    }
    if (nominalUnitWeight === null) {
      const m =
        /(?:nominal\s+unit\s+weight|unit\s+weight)\s*[:=-]?\s*(\d+(?:\.\d+)?)\s*kg/i.exec(qcText) ||
        /(\d+(?:\.\d+)?)\s*kg\s*(?:per|\/)\s*(?:piece|pc|unit)/i.exec(qcText);
      if (m) {
        const val = Number.parseFloat(m[1]);
        if (!Number.isNaN(val)) nominalUnitWeight = val;
      }
    }

    let inspectedWeight: number | null =
      typeof doc.inspectedWeight === 'number' && !Number.isNaN(doc.inspectedWeight) ? doc.inspectedWeight : null;
    let acceptedWeight: number | null =
      typeof doc.acceptedWeight === 'number' && !Number.isNaN(doc.acceptedWeight) ? doc.acceptedWeight : null;
    let heldWeight: number | null =
      typeof doc.heldWeight === 'number' && !Number.isNaN(doc.heldWeight) ? doc.heldWeight : null;

    if (inspectedWeight === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcPresentedWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          inspectedWeight = parsed.value;
          if (parsed.unit) qcWeightUnit = parsed.unit;
        }
      }
    }
    if (inspectedWeight === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcPresentedWeightMatcher(nh, nh));
      if (col && !isCountUnit(col.unit)) {
        inspectedWeight = col.value;
        if (col.unit) qcWeightUnit = col.unit;
      }
    }
    if (inspectedWeight === null) {
      const txt = extractWeightFromLabelledText(
        qcText,
        /(?:presented|inspected)(?:[^|\n]{0,40})\((\d+(?:\.\d+)?)\s*(kg|g|mt|t)(?:\s+nominal)?\)/i
      );
      if (txt) {
        inspectedWeight = txt.value;
        if (txt.unit) qcWeightUnit = txt.unit;
        if (/nominal/i.test(qcText)) qcWeightIsNominal = true;
      }
    }

    if (acceptedWeight === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcAcceptedWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          acceptedWeight = parsed.value;
          if (parsed.unit) qcWeightUnit = parsed.unit;
        }
      }
    }
    if (acceptedWeight === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcAcceptedWeightMatcher(nh, nh));
      if (col && !isCountUnit(col.unit)) {
        acceptedWeight = col.value;
        if (col.unit) qcWeightUnit = col.unit;
      }
    }
    if (acceptedWeight === null) {
      const txt = extractWeightFromLabelledText(
        qcText,
        /(?:accepted|passed|cleared)(?:[^|\n]{0,40})\((\d+(?:\.\d+)?)\s*(kg|g|mt|t)(?:\s+nominal)?\)/i
      );
      if (txt) {
        acceptedWeight = txt.value;
        if (txt.unit) qcWeightUnit = txt.unit;
        if (/nominal/i.test(qcText)) qcWeightIsNominal = true;
      }
    }

    if (heldWeight === null) {
      const f = findFieldMatch(fields, (nk, nl) => isQcHeldWeightMatcher(nk, nl));
      if (f) {
        const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
        if (parsed !== null && !isCountUnit(parsed.unit)) {
          heldWeight = parsed.value;
          if (parsed.unit) qcWeightUnit = parsed.unit;
        }
      }
    }
    if (heldWeight === null) {
      const col = matchHeaderColumn(csvEntries, (nh) => isQcHeldWeightMatcher(nh, nh));
      if (col && !isCountUnit(col.unit)) {
        heldWeight = col.value;
        if (col.unit) qcWeightUnit = col.unit;
      }
    }
    if (heldWeight === null) {
      const txt = extractWeightFromLabelledText(
        qcText,
        /(?:held|retained|rework)(?:[^|\n]{0,40})\((\d+(?:\.\d+)?)\s*(kg|g|mt|t)(?:\s+nominal)?\)/i
      );
      if (txt) {
        heldWeight = txt.value;
        if (txt.unit) qcWeightUnit = txt.unit;
        if (/nominal/i.test(qcText)) qcWeightIsNominal = true;
      }
    }

    // Safely classify scalar `doc.quantity` when weight-based so accepted weight is NEVER misassigned as presented weight
    if (qty !== null && !isCountUnit(unit)) {
      const primaryQtyField = fields.find((f) => normalizeToken(f.key) === 'quantity');
      const primaryQtyLabel = (primaryQtyField?.label || '').toLowerCase();
      const labelSaysAccepted = /(accepted|passed|cleared|ok)/.test(primaryQtyLabel);
      const labelSaysHeld = /(held|retained|rework)/.test(primaryQtyLabel);
      const labelSaysPresented = /(presented|inspected|lot|total)/.test(primaryQtyLabel);

      if (labelSaysAccepted && acceptedWeight === null) {
        acceptedWeight = qty;
      } else if (labelSaysHeld && heldWeight === null) {
        heldWeight = qty;
      } else if (labelSaysPresented && inspectedWeight === null) {
        inspectedWeight = qty;
      } else if (
        nominalUnitWeight !== null &&
        acceptedCount !== null &&
        Math.abs(qty - acceptedCount * nominalUnitWeight) < 0.01 &&
        (inspectedCount === null || Math.abs(qty - inspectedCount * nominalUnitWeight) > 0.01)
      ) {
        if (acceptedWeight === null) {
          acceptedWeight = qty;
          qcWeightIsNominal = true;
        }
      } else if (
        inspectedCount !== null &&
        acceptedCount !== null &&
        acceptedCount > 0 &&
        acceptedCount < inspectedCount &&
        nominalUnitWeight === null
      ) {
        const unitFromAccepted = qty / acceptedCount;
        const unitFromPresented = qty / inspectedCount;
        const isClean = (v: number) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-4;
        if (isClean(unitFromAccepted) && !isClean(unitFromPresented)) {
          if (acceptedWeight === null) {
            acceptedWeight = qty;
            qcWeightIsNominal = true;
          }
        } else if (isClean(unitFromPresented) && !isClean(unitFromAccepted)) {
          if (inspectedWeight === null) {
            inspectedWeight = qty;
            qcWeightIsNominal = true;
          }
        }
        // If still ambiguous, leave both null so computeSemanticQuantityChain resolves using Production Register nominalUnitWeight.
      } else if (inspectedWeight === null && acceptedWeight === null && heldWeight === null) {
        // Only treat unlabeled scalar weight as presented when there is no held/accepted split ambiguity
        inspectedWeight = qty;
      }
    }

    // Derive nominal weights when nominalUnitWeight is available on the QC document
    if (nominalUnitWeight !== null && nominalUnitWeight > 0) {
      if (inspectedWeight === null && inspectedCount !== null) {
        inspectedWeight = Number((inspectedCount * nominalUnitWeight).toFixed(2));
        qcWeightIsNominal = true;
      }
      if (acceptedWeight === null && acceptedCount !== null) {
        acceptedWeight = Number((acceptedCount * nominalUnitWeight).toFixed(2));
        qcWeightIsNominal = true;
      }
      if (heldWeight === null && heldCount !== null) {
        heldWeight = Number((heldCount * nominalUnitWeight).toFixed(2));
        qcWeightIsNominal = true;
      }
    }

    // Backfill third weight neutrally when two of three are present
    if (heldWeight === null && inspectedWeight !== null && acceptedWeight !== null && inspectedWeight >= acceptedWeight) {
      heldWeight = Number((inspectedWeight - acceptedWeight).toFixed(2));
    } else if (inspectedWeight === null && acceptedWeight !== null && heldWeight !== null) {
      inspectedWeight = Number((acceptedWeight + heldWeight).toFixed(2));
    } else if (acceptedWeight === null && inspectedWeight !== null && heldWeight !== null && inspectedWeight >= heldWeight) {
      acceptedWeight = Number((inspectedWeight - heldWeight).toFixed(2));
    }

    return {
      // `quantity` on a QC stage ALWAYS represents PRESENTED weight (never accepted weight!)
      quantity: inspectedWeight,
      unit: qcWeightUnit,
      inputQuantity: null,
      inputUnit: qcWeightUnit,
      finishedOutputQuantity: null,
      finishedOutputUnit: qcWeightUnit,
      finishedOutputCount: inspectedCount,
      finishedOutputCountUnit: qcUnit,
      nominalUnitWeight,
      processBalanceQuantity: null,
      processBalanceUnit: qcWeightUnit,
      processBalanceDerived: false,
      dispatchedCount: null,
      dispatchedCountUnit: qcUnit,
      inspectedCount,
      acceptedCount,
      heldCount,
      qcCountUnit: qcUnit,
      inspectedWeight,
      acceptedWeight,
      heldWeight,
      qcWeightUnit,
      qcWeightIsNominal,
      qcDispositionNote,
      quantityMappingNeedsReview: false,
    };
  }

  // Delivery Challan & other stages
  const qty = typeof doc.quantity === 'number' && !Number.isNaN(doc.quantity) ? doc.quantity : null;
  const unit = doc.unit || 'kg';

  let dispatchedCount: number | null =
    typeof doc.dispatchedCount === 'number' && !Number.isNaN(doc.dispatchedCount)
      ? doc.dispatchedCount
      : typeof doc.finishedOutputCount === 'number' && !Number.isNaN(doc.finishedOutputCount)
        ? doc.finishedOutputCount
        : null;
  let dispatchedCountUnit = doc.dispatchedCountUnit || doc.finishedOutputCountUnit || 'pcs';

  if (dispatchedCount === null) {
    const f = findFieldMatch(fields, (nk, nl) => isFinishedCountMatcher(nk, nl));
    if (f) {
      const parsed = parseNumericAndUnit(fieldEffectiveValue(f));
      if (parsed !== null) {
        dispatchedCount = parsed.value;
        dispatchedCountUnit = parsed.unit && isCountUnit(parsed.unit) ? parsed.unit : 'pcs';
      }
    }
  }
  if (dispatchedCount === null) {
    const col = matchHeaderColumn(csvEntries, (nh, rh) => {
      if (isFinishedCountMatcher(nh, nh)) return true;
      return /(dispatch|delivered|qty|count)/.test(nh) && Boolean(isCountUnit(extractUnitFromHeader(rh)));
    });
    if (col) {
      dispatchedCount = col.value;
      dispatchedCountUnit = col.unit && isCountUnit(col.unit) ? col.unit : 'pcs';
    }
  }
  if (dispatchedCount === null) {
    // Check materialDescription, quantity sourceSnippet, aiSummary — avoid matching remark text like "4 pcs retained"
    const primaryQtySnippet = fields.find((f) => normalizeToken(f.key) === 'quantity')?.sourceSnippet || '';
    const primaryDispatchText = [doc.materialDescription, primaryQtySnippet, doc.aiSummary].filter(Boolean).join(' | ');
    const cnt = extractCountFromText(primaryDispatchText);
    if (cnt) {
      dispatchedCount = cnt.value;
      dispatchedCountUnit = cnt.unit;
    }
  }

  return {
    quantity: qty,
    unit,
    inputQuantity: null,
    inputUnit: unit,
    finishedOutputQuantity: null,
    finishedOutputUnit: unit,
    finishedOutputCount: doc.category === 'delivery_challan' ? dispatchedCount : null,
    finishedOutputCountUnit: dispatchedCountUnit,
    nominalUnitWeight:
      typeof doc.nominalUnitWeight === 'number' && !Number.isNaN(doc.nominalUnitWeight) ? doc.nominalUnitWeight : null,
    processBalanceQuantity: null,
    processBalanceUnit: unit,
    processBalanceDerived: false,
    dispatchedCount: doc.category === 'delivery_challan' ? dispatchedCount : null,
    dispatchedCountUnit,
    inspectedCount: null,
    acceptedCount: null,
    heldCount: null,
    qcCountUnit: 'pcs',
    inspectedWeight: null,
    acceptedWeight: null,
    heldWeight: null,
    qcWeightUnit: unit,
    qcWeightIsNominal: false,
    quantityMappingNeedsReview: false,
  };
}

/**
 * Shared dynamic batch quantity reconciliation chain.
 *
 * Exact semantic transitions:
 * - Supplier Invoice -> GRN: Invoice qty vs Received qty
 * - GRN -> Job-Work Slip: Received qty vs Material issued
 * - Job-Work Slip -> Production Register: Material issued vs Production INPUT quantity
 * - Production Register -> Delivery Challan (or QC): FINISHED OUTPUT quantity vs Dispatched/Inspected quantity
 * - Production Register -> Delivery Challan (pieces): Finished piece count vs Dispatched piece count
 */
export function computeSemanticQuantityChain(
  batch: ProductionBatch,
  documents: DocumentRecord[],
  scope: 'all' | 'demo' | 'live' = 'all'
): QuantityStageMetric[] {
  const isDemo = (d: DocumentRecord) => d.recordOrigin === 'demo' || (d.recordOrigin === undefined && d.isDemo === true);

  const batchDocs = documents.filter((d) => {
    const inBatch = batch.documentIds.includes(d.id) || d.batchId === batch.id;
    if (!inBatch) return false;
    if (scope === 'demo') return isDemo(d);
    if (scope === 'live') return !isDemo(d);
    return true;
  });

  const metrics: QuantityStageMetric[] = [];
  let prevOutgoingQty: number | null = null;
  let prevOutgoingUnit = 'kg';
  let prevStageKey: string | null = null;
  let prevStageLabel = '';
  let prevOutgoingWasUnresolvedOutput = false;
  let prevPieceCount: number | null = null;
  let prevPieceUnit = 'pcs';
  let prevDocRemarks: string | undefined;
  let productionOutputWeight: number | null = null;
  let productionOutputUnit = 'kg';
  let productionPieceCount: number | null = null;
  let productionPieceUnit = 'pcs';
  let productionNominalUnitWeight: number | null = null;
  let qcDocumentNumber: string | undefined;
  let qcPresentedCount: number | null = null;
  let qcPresentedWeight: number | null = null;
  let qcAcceptedCount: number | null = null;
  let qcAcceptedWeight: number | null = null;
  let qcHeldCount: number | null = null;
  let qcHeldWeight: number | null = null;
  let qcWeightUnitRef = 'kg';
  let qcWeightIsNominalRef = false;
  let qcDispositionNoteRef: string | undefined;

  for (const stage of STAGE_ORDER) {
    const match = batchDocs.find((d) => stage.categories.includes(d.category));
    if (!match) {
      metrics.push({
        stage: stage.label,
        quantity: null,
        unit: prevOutgoingUnit,
        deltaFromPrevious: null,
        status: 'missing',
      });
      continue;
    }

    const resolved = resolveDocumentQuantities(match);
    const neutralReason = extractNeutralReason(match.remarks) || extractNeutralReason(prevDocRemarks);

    if (stage.key === 'production') {
      // Incoming comparison: previous stage (e.g., Job-Work Slip material issued) vs Production INPUT quantity
      let inputDelta: number | null = null;
      let inputStatus: QuantityStageMetric['inputStatus'] = 'matched';
      let inputDeltaNote: string | undefined;

      if (resolved.inputQuantity !== null && prevOutgoingQty !== null) {
        if (resolved.inputUnit.toLowerCase() === prevOutgoingUnit.toLowerCase()) {
          inputDelta = Number((resolved.inputQuantity - prevOutgoingQty).toFixed(2));
          if (inputDelta !== 0) {
            inputStatus = 'difference';
            inputDeltaNote = `Difference of ${Math.abs(inputDelta)} ${resolved.inputUnit} between ${prevStageLabel} (${prevOutgoingQty} ${prevOutgoingUnit}) and production input (${resolved.inputQuantity} ${resolved.inputUnit}).${neutralReason ? ` ${neutralReason}` : ' Requires human review before assigning a cause.'}`;
          }
        } else {
          inputStatus = 'unit_converted';
          inputDeltaNote = `Unit changed from ${prevOutgoingUnit} to ${resolved.inputUnit}; confirm conversion factor manually.`;
        }
      } else if (resolved.inputQuantity === null && prevOutgoingQty !== null) {
        inputStatus = 'needs_review';
        inputDeltaNote = 'Production input quantity could not be identified for comparison against material issued.';
      }

      // Internal process balance (input vs finished output — neutral, never auto-labelled as wastage/loss/defect)
      let processBalanceNote: string | undefined;
      if (resolved.processBalanceQuantity !== null && resolved.processBalanceQuantity !== 0) {
        processBalanceNote = `Process balance of ${Math.abs(resolved.processBalanceQuantity)} ${resolved.processBalanceUnit} (${resolved.inputQuantity ?? '—'} ${resolved.inputUnit} input → ${resolved.finishedOutputQuantity ?? '—'} ${resolved.finishedOutputUnit} finished output). Pending supervisor reconciliation — LotLink AI does not classify this as wastage, scrap, or defect.`;
      }

      // Outgoing stage value carried forward to QC / Delivery Challan MUST be finishedOutputQuantity (never inputQuantity!)
      const stageStatus: QuantityStageMetric['status'] = resolved.quantityMappingNeedsReview
        ? 'needs_review'
        : inputStatus === 'difference'
          ? 'difference'
          : inputStatus === 'unit_converted'
            ? 'unit_converted'
            : 'matched';

      metrics.push({
        stage: stage.label,
        documentId: match.id,
        documentNumber: match.documentNumber || match.fileName,
        quantity: resolved.finishedOutputQuantity,
        unit: resolved.finishedOutputUnit,
        deltaFromPrevious: inputDelta,
        deltaNote: inputDeltaNote,
        comparisonLabel:
          prevStageKey === 'jobwork'
            ? 'Material issued vs production input'
            : `${prevStageLabel || 'Previous'} vs production input`,
        status: stageStatus,
        inputQuantity: resolved.inputQuantity,
        inputUnit: resolved.inputUnit,
        inputDeltaFromPrevious: inputDelta,
        inputDeltaNote,
        inputStatus,
        finishedOutputQuantity: resolved.finishedOutputQuantity,
        finishedOutputUnit: resolved.finishedOutputUnit,
        processBalanceQuantity: resolved.processBalanceQuantity,
        processBalanceUnit: resolved.processBalanceUnit,
        processBalanceNote,
        nominalUnitWeight: resolved.nominalUnitWeight,
        pieceCount: resolved.finishedOutputCount,
        pieceCountUnit: resolved.finishedOutputCountUnit,
        mappingNeedsReview: resolved.quantityMappingNeedsReview,
        mappingNote: resolved.quantityMappingNote,
      });

      // Advance cursor using FINISHED OUTPUT ONLY
      if (resolved.finishedOutputQuantity !== null) {
        prevOutgoingQty = resolved.finishedOutputQuantity;
        prevOutgoingUnit = resolved.finishedOutputUnit;
        productionOutputWeight = resolved.finishedOutputQuantity;
        productionOutputUnit = resolved.finishedOutputUnit;
        prevOutgoingWasUnresolvedOutput = false;
      } else {
        prevOutgoingQty = null;
        prevOutgoingWasUnresolvedOutput = true;
      }
      prevPieceCount = resolved.finishedOutputCount;
      prevPieceUnit = resolved.finishedOutputCountUnit;
      productionPieceCount = resolved.finishedOutputCount;
      productionPieceUnit = resolved.finishedOutputCountUnit;
      productionNominalUnitWeight =
        resolved.nominalUnitWeight !== null && resolved.nominalUnitWeight > 0
          ? resolved.nominalUnitWeight
          : resolved.finishedOutputQuantity !== null &&
              resolved.finishedOutputCount !== null &&
              resolved.finishedOutputCount > 0
            ? Number((resolved.finishedOutputQuantity / resolved.finishedOutputCount).toFixed(4))
            : null;
      prevStageKey = stage.key;
      prevStageLabel = stage.label;
      prevDocRemarks = match.remarks;
      continue;
    }

    // Quality Inspection stage — keeps PRESENTED, ACCEPTED, and HELD strictly separate (counts & nominal weights).
    // Comparison 1: Production finished output -> QC quantity presented (never substitute accepted for presented!).
    if (stage.key === 'quality') {
      const qcUnit = resolved.qcCountUnit || 'pcs';
      const weightUnit = resolved.qcWeightUnit || productionOutputUnit || 'kg';
      const effectiveUnitWt = resolved.nominalUnitWeight ?? productionNominalUnitWeight;
      const presented = resolved.inspectedCount;
      const accepted = resolved.acceptedCount;
      const held = resolved.heldCount;
      const disp = resolved.qcDispositionNote;

      let weightIsNominal = resolved.qcWeightIsNominal;
      let presentedWt = resolved.inspectedWeight;
      let acceptedWt = resolved.acceptedWeight;
      let heldWt = resolved.heldWeight;

      if (effectiveUnitWt !== null && effectiveUnitWt > 0) {
        if (presentedWt === null && presented !== null) {
          presentedWt = Number((presented * effectiveUnitWt).toFixed(2));
          weightIsNominal = true;
        }
        if (acceptedWt === null && accepted !== null) {
          acceptedWt = Number((accepted * effectiveUnitWt).toFixed(2));
          weightIsNominal = true;
        }
        if (heldWt === null && held !== null) {
          heldWt = Number((held * effectiveUnitWt).toFixed(2));
          weightIsNominal = true;
        }
      }
      // Backfill third weight neutrally if two of three are present
      if (heldWt === null && presentedWt !== null && acceptedWt !== null && presentedWt >= acceptedWt) {
        heldWt = Number((presentedWt - acceptedWt).toFixed(2));
      } else if (presentedWt === null && acceptedWt !== null && heldWt !== null) {
        presentedWt = Number((acceptedWt + heldWt).toFixed(2));
      } else if (acceptedWt === null && presentedWt !== null && heldWt !== null && presentedWt >= heldWt) {
        acceptedWt = Number((presentedWt - heldWt).toFixed(2));
      }

      // Guard: if a legacy QC record stored accepted weight as scalar `quantity` while counts match production output,
      // never compare accepted weight against Production Register finished output as if it were presented weight!
      if (
        presented !== null &&
        productionPieceCount !== null &&
        presented === productionPieceCount &&
        accepted !== null &&
        accepted < presented &&
        presentedWt !== null &&
        acceptedWt !== null &&
        Math.abs(presentedWt - acceptedWt) < 0.01 &&
        effectiveUnitWt !== null &&
        effectiveUnitWt > 0
      ) {
        presentedWt = Number((presented * effectiveUnitWt).toFixed(2));
        heldWt = held !== null ? Number((held * effectiveUnitWt).toFixed(2)) : Number((presentedWt - acceptedWt).toFixed(2));
        weightIsNominal = true;
      }

      let status: QuantityStageMetric['status'] = 'matched';
      let delta: number | null = null;
      let deltaNote: string | undefined;
      let pieceDelta: number | null = null;
      let pieceDeltaNote: string | undefined;

      const prodBaseWt = productionOutputWeight ?? prevOutgoingQty;
      const prodBaseUnit = productionOutputWeight !== null ? productionOutputUnit : prevOutgoingUnit;

      if (presentedWt !== null && prodBaseWt !== null && weightUnit.toLowerCase() === prodBaseUnit.toLowerCase()) {
        delta = Number((presentedWt - prodBaseWt).toFixed(2));
        if (delta !== 0) {
          status = 'difference';
          deltaNote = `Weight difference of ${Math.abs(delta)} ${weightUnit} between finished production output (${prodBaseWt} ${prodBaseUnit}) and QC quantity presented (${presentedWt} ${weightUnit}${weightIsNominal ? ' nominal' : ''}).`;
        }
      }

      if (presented !== null && productionPieceCount !== null) {
        pieceDelta = Number((presented - productionPieceCount).toFixed(2));
        if (pieceDelta !== 0) {
          status = 'difference';
          pieceDeltaNote = `QC presented count (${presented} ${qcUnit}) differs from Production Register finished units (${productionPieceCount} ${productionPieceUnit}) by ${pieceDelta > 0 ? '+' : ''}${pieceDelta} ${qcUnit}.`;
        }
      }

      if (accepted !== null || held !== null || presented !== null) {
        const nomTag = weightIsNominal ? ' nominal' : '';
        const parts: string[] = [];
        if (presented !== null) {
          parts.push(`${presented} ${qcUnit} presented${presentedWt !== null ? ` (${presentedWt} ${weightUnit}${nomTag})` : ''}`);
        }
        if (accepted !== null) {
          parts.push(`${accepted} ${qcUnit} accepted${acceptedWt !== null ? ` (${acceptedWt} ${weightUnit}${nomTag})` : ''}`);
        }
        if (held !== null && held > 0) {
          parts.push(
            `${held} ${qcUnit} held${disp ? ` for ${disp}` : ''}${heldWt !== null ? ` (${heldWt} ${weightUnit}${nomTag})` : ''}`
          );
        }
        const qcLine = parts.join(', ');
        const matchLine =
          delta === 0 && pieceDelta === 0 && presentedWt !== null && presented !== null
            ? ` Matches Production Register finished output (${prodBaseWt} ${prodBaseUnit} / ${productionPieceCount} ${productionPieceUnit}; difference = 0).`
            : '';
        deltaNote = deltaNote ? `${deltaNote} ${qcLine}.` : `${qcLine}.${matchLine}`;
      }

      qcDocumentNumber = match.documentNumber || match.fileName;
      qcPresentedCount = presented;
      qcPresentedWeight = presentedWt;
      qcAcceptedCount = accepted;
      qcAcceptedWeight = acceptedWt;
      qcHeldCount = held;
      qcHeldWeight = heldWt;
      qcWeightUnitRef = weightUnit;
      qcWeightIsNominalRef = weightIsNominal;
      qcDispositionNoteRef = disp;

      // Preserve Production Register finished output weight cursor if QC presented weight is absent
      if (presentedWt !== null) {
        prevOutgoingQty = presentedWt;
        prevOutgoingUnit = weightUnit;
      }
      if (presented !== null) {
        prevPieceCount = presented;
        prevPieceUnit = qcUnit;
      }
      prevStageKey = stage.key;
      prevStageLabel = stage.label;
      prevDocRemarks = match.remarks;

      metrics.push({
        stage: stage.label,
        documentId: match.id,
        documentNumber: match.documentNumber || match.fileName,
        // `quantity` is ALWAYS QC PRESENTED weight (never accepted weight!)
        quantity: presentedWt,
        unit: presentedWt !== null ? weightUnit : qcUnit,
        deltaFromPrevious: delta,
        deltaNote,
        comparisonLabel: 'Production finished output vs QC presented',
        status,
        pieceCount: presented,
        pieceCountUnit: presented !== null ? qcUnit : undefined,
        pieceCountDeltaFromPrevious: pieceDelta,
        pieceCountDeltaNote: pieceDeltaNote,
        inspectedCount: presented,
        inspectedWeight: presentedWt,
        acceptedCount: accepted,
        acceptedWeight: acceptedWt,
        heldCount: held,
        heldWeight: heldWt,
        qcCountUnit: qcUnit,
        qcWeightUnit: weightUnit,
        qcWeightIsNominal: weightIsNominal,
        qcDispositionNote: disp,
      });
      continue;
    }

    // Standard non-production stage (Invoice, GRN, Job-Work, Delivery Challan)
    const qty = resolved.quantity;
    const unit = resolved.unit;
    let delta: number | null = null;
    let status: QuantityStageMetric['status'] = 'matched';
    let deltaNote: string | undefined;
    let comparisonLabel: string | undefined;

    if (prevStageKey === 'invoice' && stage.key === 'grn') {
      comparisonLabel = 'Invoice qty vs received qty';
    } else if (prevStageKey === 'grn' && stage.key === 'jobwork') {
      comparisonLabel = 'Received qty vs material issued';
    } else if (stage.key === 'delivery' && (prevStageKey === 'production' || (prevStageKey === 'quality' && productionOutputWeight !== null))) {
      comparisonLabel = 'Production finished output vs dispatched qty';
    }

    // Delivery Challan weight delta is ALWAYS anchored to Production Register finished output (never QC accepted!)
    const compareBaseQty =
      stage.key === 'delivery' && productionOutputWeight !== null
        ? productionOutputWeight
        : prevOutgoingQty;
    const compareBaseUnit =
      stage.key === 'delivery' && productionOutputWeight !== null
        ? productionOutputUnit
        : prevOutgoingUnit;
    const isFromProductionOutput =
      stage.key === 'delivery' && productionOutputWeight !== null
        ? true
        : prevStageKey === 'production';

    // Piece count comparison: always compare Production Register finished pieces vs Delivery Challan dispatched pieces
    let pieceCountDelta: number | null = null;
    let pieceCountDeltaNote: string | undefined;
    const stagePieceCount = stage.key === 'delivery' ? resolved.dispatchedCount : null;
    const stagePieceUnit = stage.key === 'delivery' ? resolved.dispatchedCountUnit : 'pcs';
    const basePieceCount =
      stage.key === 'delivery' && productionPieceCount !== null ? productionPieceCount : prevPieceCount;
    const basePieceUnit =
      stage.key === 'delivery' && productionPieceCount !== null ? productionPieceUnit : prevPieceUnit;

    // Separate Comparison 2: QC accepted quantity -> Delivery Challan
    let qcAcceptedToDeliveryWeightDelta: number | null = null;
    let qcAcceptedToDeliveryPieceDelta: number | null = null;
    let qcAcceptedToDeliveryNote: string | undefined;
    let explainedByQcHeld = false;

    if (stage.key === 'delivery' && qcAcceptedCount !== null && stagePieceCount !== null) {
      qcAcceptedToDeliveryPieceDelta = Number((stagePieceCount - qcAcceptedCount).toFixed(2));
    }
    if (
      stage.key === 'delivery' &&
      qcAcceptedWeight !== null &&
      qty !== null &&
      qcWeightUnitRef.toLowerCase() === unit.toLowerCase()
    ) {
      qcAcceptedToDeliveryWeightDelta = Number((qty - qcAcceptedWeight).toFixed(2));
    }
    if (
      stage.key === 'delivery' &&
      (qcAcceptedToDeliveryWeightDelta !== null || qcAcceptedToDeliveryPieceDelta !== null)
    ) {
      const nomTag = qcWeightIsNominalRef ? ' nominal' : '';
      const wtMatch = qcAcceptedToDeliveryWeightDelta === null || qcAcceptedToDeliveryWeightDelta === 0;
      const pcMatch = qcAcceptedToDeliveryPieceDelta === null || qcAcceptedToDeliveryPieceDelta === 0;
      if (wtMatch && pcMatch) {
        qcAcceptedToDeliveryNote = `QC accepted quantity (${qcAcceptedWeight !== null ? `${qcAcceptedWeight} ${qcWeightUnitRef}${nomTag} / ` : ''}${qcAcceptedCount ?? '—'} ${stagePieceUnit}) matches Delivery Challan (${qty !== null ? `${qty} ${unit} / ` : ''}${stagePieceCount ?? '—'} ${stagePieceUnit}) — difference = 0.`;
      } else {
        qcAcceptedToDeliveryNote = `QC accepted quantity (${qcAcceptedWeight !== null ? `${qcAcceptedWeight} ${qcWeightUnitRef}${nomTag} / ` : ''}${qcAcceptedCount ?? '—'} ${stagePieceUnit}) differs from Delivery Challan (${qty !== null ? `${qty} ${unit} / ` : ''}${stagePieceCount ?? '—'} ${stagePieceUnit}). Review manually.`;
      }
    }

    if (prevOutgoingWasUnresolvedOutput && qty !== null) {
      status = 'needs_review';
      deltaNote =
        'Previous Production Register has no confidently identified finished output quantity. Input quantity is NOT substituted — please review and confirm finished output manually.';
    } else if (qty !== null && compareBaseQty !== null) {
      if (unit.toLowerCase() === compareBaseUnit.toLowerCase()) {
        delta = Number((qty - compareBaseQty).toFixed(2));
        if (delta !== 0) {
          // Check whether Production -> Delivery weight delta is FULLY explained by QC-held quantity
          const dcMatchesQcAcceptedWeight =
            qcAcceptedToDeliveryWeightDelta !== null && qcAcceptedToDeliveryWeightDelta === 0;
          const dcMatchesQcAcceptedPieces =
            qcAcceptedToDeliveryPieceDelta === null || qcAcceptedToDeliveryPieceDelta === 0;
          const heldExplainsWeight =
            qcHeldWeight !== null &&
            qcHeldWeight > 0 &&
            Math.abs(Math.abs(delta) - qcHeldWeight) < 0.01 &&
            delta < 0;

          if (stage.key === 'delivery' && isFromProductionOutput && heldExplainsWeight && dcMatchesQcAcceptedWeight && dcMatchesQcAcceptedPieces) {
            explainedByQcHeld = true;
            status = 'matched';
            const nomTag = qcWeightIsNominalRef ? ' nominal' : '';
            deltaNote = `Difference of ${Math.abs(delta)} ${unit} between finished production output (${compareBaseQty} ${compareBaseUnit}) and Delivery Challan (${qty} ${unit}), explained by ${qcHeldCount ?? '-'} ${stagePieceUnit} (${qcHeldWeight} ${qcWeightUnitRef}${nomTag}) held${qcDispositionNoteRef ? ` for ${qcDispositionNoteRef}` : ''} on ${qcDocumentNumber || 'QC report'}. Not classified as unexplained loss, scrap, or defect.`.replace(/\s+/g, ' ').trim();
          } else {
            status = 'difference';
            const fromLabel = isFromProductionOutput ? 'finished production output' : prevStageLabel.toLowerCase();
            const toLabel = stage.key === 'delivery' ? 'dispatched quantity' : stage.label.toLowerCase();
            const specificReason = extractNeutralReason(match.remarks);
            deltaNote = `Difference of ${Math.abs(delta)} ${unit} between ${fromLabel} (${compareBaseQty} ${compareBaseUnit}) and ${toLabel} (${qty} ${unit}).${specificReason ? ` ${specificReason}` : ' Review manually — LotLink AI does not assume wastage, scrap, loss, or defect.'}`;
          }
        }
      } else {
        status = 'unit_converted';
        deltaNote = `Unit changed from ${compareBaseUnit} to ${unit}; confirm conversion factor manually.`;
      }
    }

    if (stage.key === 'delivery' && stagePieceCount !== null && basePieceCount !== null) {
      pieceCountDelta = Number((stagePieceCount - basePieceCount).toFixed(2));
      if (pieceCountDelta !== 0) {
        const heldExplainsPieces =
          qcHeldCount !== null &&
          qcHeldCount > 0 &&
          Math.abs(Math.abs(pieceCountDelta) - qcHeldCount) < 0.01 &&
          pieceCountDelta < 0 &&
          qcAcceptedCount !== null &&
          qcAcceptedCount === stagePieceCount;

        if (heldExplainsPieces) {
          explainedByQcHeld = true;
          const nomTag = qcWeightIsNominalRef ? ' nominal' : '';
          pieceCountDeltaNote = `Piece count difference: ${basePieceCount} ${basePieceUnit} finished → ${stagePieceCount} ${stagePieceUnit} dispatched (${pieceCountDelta} ${stagePieceUnit}), explained by ${qcHeldCount} ${stagePieceUnit}${qcHeldWeight !== null ? ` (${qcHeldWeight} ${qcWeightUnitRef}${nomTag})` : ''} held${qcDispositionNoteRef ? ` for ${qcDispositionNoteRef}` : ''} on ${qcDocumentNumber || 'QC report'}. Not classified as unexplained loss, scrap, or defect.`;
        } else {
          const specificReason = extractNeutralReason(match.remarks) || '';
          pieceCountDeltaNote = `Piece count difference: ${basePieceCount} ${basePieceUnit} finished → ${stagePieceCount} ${stagePieceUnit} dispatched (${pieceCountDelta > 0 ? '+' : ''}${pieceCountDelta} ${stagePieceUnit}).${specificReason ? ` ${specificReason}` : ' Review manually before assigning a cause.'}`;
        }
      }
    }

    if (qty !== null) {
      prevOutgoingQty = qty;
      prevOutgoingUnit = unit;
      prevOutgoingWasUnresolvedOutput = false;
    }
    if (stage.key === 'delivery' && stagePieceCount !== null) {
      prevPieceCount = stagePieceCount;
      prevPieceUnit = stagePieceUnit;
    }
    prevStageKey = stage.key;
    prevStageLabel = stage.label;
    prevDocRemarks = match.remarks;

    metrics.push({
      stage: stage.label,
      documentId: match.id,
      documentNumber: match.documentNumber || match.fileName,
      quantity: qty,
      unit,
      deltaFromPrevious: delta,
      deltaNote,
      comparisonLabel,
      status,
      pieceCount: stagePieceCount,
      pieceCountUnit: stagePieceCount !== null ? stagePieceUnit : undefined,
      pieceCountDeltaFromPrevious: pieceCountDelta,
      pieceCountDeltaNote,
      ...(stage.key === 'delivery' && qcPresentedCount !== null ? { qcDispositionNote: qcDispositionNoteRef } : {}),
      ...(stage.key === 'delivery' && (qcAcceptedToDeliveryWeightDelta !== null || qcAcceptedToDeliveryPieceDelta !== null)
        ? {
            explainedByQcHeld,
            qcAcceptedToDeliveryWeightDelta,
            qcAcceptedToDeliveryPieceDelta,
            qcAcceptedToDeliveryNote,
          }
        : {}),
    });
  }

  return metrics;
}

/**
 * Deterministic, mutually-exclusive verification summary shared across
 * Dashboard, ReportsView, PDF export, and Buyer Public View.
 *
 * Partition invariant:
 *   missingCount + discrepancyCount + duplicateAlertCount + informationalCount === totalFindingsCount
 *   openActionableCount === missingCount + discrepancyCount + duplicateAlertCount
 */
export function computeVerificationSummary(
  relationships: EvidenceRelationship[],
  findings: ReconciliationFinding[]
): Required<VerificationSummary> {
  const activeRels = relationships.filter((r) => r.status !== 'dismissed');
  const verifiedCount = activeRels.filter((r) => r.status === 'verified_by_user').length;
  const pendingCount = activeRels.filter(
    (r) => r.status === 'ai_suggested' || r.status === 'pending_review'
  ).length;

  let missingCount = 0;
  let duplicateAlertCount = 0;
  let informationalCount = 0;
  let discrepancyCount = 0;

  for (const f of findings) {
    if (f.type === 'missing_supporting_record') {
      missingCount++;
    } else if (f.type === 'duplicate_document_number') {
      duplicateAlertCount++;
    } else if (f.severity === 'info') {
      informationalCount++;
    } else {
      discrepancyCount++;
    }
  }

  const openActionableCount = missingCount + discrepancyCount + duplicateAlertCount;
  const totalFindingsCount = findings.length;

  return {
    verifiedCount,
    pendingCount,
    missingCount,
    discrepancyCount,
    duplicateAlertCount,
    openActionableCount,
    informationalCount,
    totalFindingsCount,
  };
}
