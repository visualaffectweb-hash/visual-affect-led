// Review-only bridge from saved wall calculations to proposal-shaped candidates.
// Not imported by proposals.js. These candidates must not be saved as priced lines.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function requiredText(value, path) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${path} must be a nonempty string`);
}
function quantity(value, path, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new TypeError(`${path} must be a safe integer >= ${minimum}`);
  }
}

/**
 * Produce an unpriced review draft, never a customer-ready proposal.
 * calculationRef is a caller-supplied saved revision/hash identifier, not verified here.
 * basis is explicitly 'counts' (installed requirements) or 'packing' (includes spares/cases).
 * Engine quantities already cover output.qty walls; no additional multiplier is applied.
 * No inventory matching, billability inference, rate selection, totals, or persistence.
 */
export function calculationToProposalDraft({ wallId, calculationRef, output, basis } = {}) {
  requiredText(wallId, 'wallId');
  requiredText(calculationRef, 'calculationRef');
  if (basis !== 'counts' && basis !== 'packing') throw new TypeError('basis must be counts or packing');
  if (!record(output)) throw new TypeError('output must be an object');
  quantity(output.qty, 'output.qty', 1);
  if (!record(output[basis])) throw new TypeError(`output.${basis} must be an object`);

  const candidates = [], annotations = [];
  for (const [name, value] of Object.entries(output[basis])) {
    requiredText(name, `output.${basis} key`);
    const provenance = { wallId, calculationRef, basis, sourceKey: name, wallQuantity: output.qty };
    if (basis === 'counts' && typeof value === 'string') {
      requiredText(value, `counts.${name}`);
      annotations.push({ name, text: value, provenance });
      continue;
    }
    if (basis === 'packing' && !record(value)) throw new TypeError(`packing.${name} must be an object`);
    const qty = basis === 'packing' ? value.qty : value;
    quantity(qty, `${basis}.${name}.qty`);
    const note = basis === 'packing' ? (value.note ?? '') : '';
    if (typeof note !== 'string') throw new TypeError(`packing.${name}.note must be a string`);
    if (!qty) continue;
    candidates.push({ name, qty, unit: 'ea', unit_price: null, note, provenance });
  }
  return {
    version: 1,
    status: 'requires_review',
    candidates,
    annotations,
    reviewRequired: ['billable_items', 'inventory_mapping', 'rates_and_duration'],
  };
}
