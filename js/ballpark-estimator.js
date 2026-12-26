// Pure modular single-screen estimate, outline §§9.1/9.10, pp.9/12.
// Rates and geometry are supplied explicitly by versioned configuration. No DB,
// inventory/packing matching, quote generation, or implicit house-rate defaults.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// Unit conversion can put an exact boundary a few IEEE-754 ulps above/below it.
// This is numerical normalization, not a physical-size or currency rounding rule.
const near = (a, b) => Math.abs(a - b) <= 4 * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
const snapInteger = value => {
  const rounded = Math.round(value);
  // Do not collapse a positive sub-panel width to zero before applying ceil.
  return rounded !== 0 && near(value, rounded) ? rounded : value;
};
function number(value, name, positive = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || (positive ? value <= 0 : value < 0)) {
    throw new TypeError(`${name} must be a finite ${positive ? 'positive' : 'nonnegative'} number`);
  }
}
function integer(value, name, positive = false) {
  number(value, name, positive);
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} must be a safe integer`);
}
function fields(input, allowed) {
  if (!object(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    throw new TypeError(`Only ${allowed.join(', ')} are supported`);
  }
}
function validateConfig(config) {
  if (!object(config) || typeof config.version !== 'string' || !config.version.trim() || config.currency !== 'USD') {
    throw new TypeError('A versioned USD configuration is required');
  }
  for (const key of ['mmPerFoot', 'panelWidthMm', 'fullPanelHeightMm', 'fillerPanelHeightMm', 'fillerThresholdMm']) number(config[key], key, true);
  if (config.fillerThresholdMm >= config.fullPanelHeightMm || config.fillerPanelHeightMm > config.fullPanelHeightMm) {
    throw new RangeError('Invalid filler geometry');
  }
  for (const key of ['riggingBlockPanels', 'gearBlockPanels']) integer(config[key], key, true);
  for (const key of ['fullPanelRate', 'fillerPanelRate', 'riggingFirstBlock', 'riggingAdditionalBlock', 'laborFlat', 'lowFactor', 'highFactor']) number(config[key], key);
  if (config.lowFactor > config.highFactor) throw new RangeError('Range factors are reversed');
  if (!object(config.gearRates)) throw new TypeError('Gear rates are required');
  for (const key of ['laptop', 'riser', 'processing', 'signalDistribution']) number(config.gearRates[key], `gearRates.${key}`);
}

/** Count-only pricing, with no inference of billability from an inventory list. */
export function priceBallparkPanels(input, config) {
  fields(input, ['fullPanels', 'fillerPanels']);
  validateConfig(config);
  const { fullPanels, fillerPanels } = input;
  integer(fullPanels, 'fullPanels'); integer(fillerPanels, 'fillerPanels');
  const totalPanels = fullPanels + fillerPanels;
  integer(totalPanels, 'totalPanels', true);
  const riggingBlocks = Math.ceil(totalPanels / config.riggingBlockPanels);
  const gearBlocks = Math.ceil(totalPanels / config.gearBlockPanels);
  const panelCharge = fullPanels * config.fullPanelRate + fillerPanels * config.fillerPanelRate;
  const rigging = config.riggingFirstBlock + (riggingBlocks - 1) * config.riggingAdditionalBlock;
  const gearPerBlock = config.gearRates.laptop + config.gearRates.riser + config.gearRates.processing + config.gearRates.signalDistribution;
  const gear = gearBlocks * gearPerBlock;
  const base = panelCharge + rigging + config.laborFlat + gear;
  const low = base * config.lowFactor, high = base * config.highFactor;
  for (const value of [panelCharge, rigging, gearPerBlock, gear, base, low, high]) {
    if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) throw new RangeError('Estimate exceeds safe numeric range');
  }
  return {
    kind: 'ballpark_estimate', label: 'Ballpark estimate — not a final quote', currency: config.currency,
    scope: 'single modular screen; one event',
    panels: { fullPanels, fillerPanels, totalPanels },
    breakdown: { panelCharge, riggingBlocks, rigging, laborFlat: config.laborFlat, gearBlocks, gearPerBlock, gear },
    base, range: { low, high }, rounding: 'unrounded; display policy not specified in outline',
    included: ['Standard MD/DC/VA trucking'],
    exclusions: ['Rental duration', 'Indoor versus outdoor', 'Content operation', 'Extra technicians', 'Unusual venue or power needs', 'Travel beyond MD/DC/VA'],
    // Retain the exact supplied config snapshot; version is not an authenticated server revision.
    configuration: JSON.parse(JSON.stringify(config)),
  };
}

/** Feet in; outline layout rules out. Does not alter the production routing engine. */
export function estimateModularBallpark(input, config) {
  fields(input, ['widthFt', 'heightFt']);
  validateConfig(config);
  const { widthFt, heightFt } = input;
  number(widthFt, 'widthFt', true); number(heightFt, 'heightFt', true);
  const widthMm = widthFt * config.mmPerFoot, heightMm = heightFt * config.mmPerFoot;
  const columns = Math.ceil(snapInteger(widthMm / config.panelWidthMm));
  const fullRows = Math.floor(snapInteger(heightMm / config.fullPanelHeightMm));
  const remainderMm = Math.max(0, heightMm - fullRows * config.fullPanelHeightMm);
  const fillerRows = remainderMm >= config.fillerThresholdMm || near(remainderMm, config.fillerThresholdMm) ? 1 : 0;
  integer(columns, 'columns', true); integer(fullRows, 'fullRows');
  const fullPanels = columns * fullRows, fillerPanels = columns * fillerRows;
  const estimate = priceBallparkPanels({ fullPanels, fillerPanels }, config);
  const actualWidthMm = columns * config.panelWidthMm;
  const actualHeightMm = fullRows * config.fullPanelHeightMm + fillerRows * config.fillerPanelHeightMm;
  for (const value of [widthMm, heightMm, actualWidthMm, actualHeightMm]) {
    if (!Number.isFinite(value) || value > Number.MAX_SAFE_INTEGER) throw new RangeError('Dimensions exceed safe numeric range');
  }
  return { ...estimate, requested: { widthFt, heightFt }, layout: {
    columns, fullRows, remainderMm, fillerRows, actualWidthMm, actualHeightMm,
    actualWidthFt: actualWidthMm / config.mmPerFoot, actualHeightFt: actualHeightMm / config.mmPerFoot,
  } };
}
