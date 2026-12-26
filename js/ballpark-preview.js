import { estimateModularBallpark, priceBallparkPanels } from './ballpark-estimator.js';

const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => new Intl.NumberFormat('en-US', { style:'currency', currency:'USD', minimumFractionDigits:2, maximumFractionDigits:2 }).format(value);
const feet = value => new Intl.NumberFormat('en-US', { maximumFractionDigits:3 }).format(value);

/** Read-only DOM integration. Only form inputs and this output region are touched. */
export function mountBallparkPreview(form, output, config) {
  // Validate and snapshot configuration without presenting a fabricated estimate.
  config = priceBallparkPanels({fullPanels:1,fillerPanels:0},config).configuration;
  let current = null;
  const read = name => form.elements.namedItem(name)?.value?.trim() ?? '';
  function update() {
    // Clear old results before validating so an invalid edit never retains a price.
    current = null;
    if (read('screenQuantity') === '' || Number(read('screenQuantity')) !== 1) {
      output.innerHTML = '<p role="alert">This preview supports exactly one modular screen. Multi-screen totals are not calculated.</p>';
      return;
    }
    if (!read('widthFt') || !read('heightFt')) {
      output.innerHTML = '<p>Enter the requested width and height to see a ballpark estimate.</p>';
      return;
    }
    try {
      current = estimateModularBallpark({widthFt:Number(read('widthFt')),heightFt:Number(read('heightFt'))},config);
    } catch {
      output.innerHTML = '<p role="alert">No estimate: enter positive dimensions that produce at least one panel within the supported numeric range.</p>';
      return;
    }
    const {requested,layout,panels,breakdown,range} = current;
    output.innerHTML = `
      <h2>Ballpark estimate — not a final quote</h2>
      <p class="estimate-range">${money(range.low)} – ${money(range.high)}</p>
      <p><strong>One modular screen · one event · non-binding estimate</strong></p>
      <dl class="estimate-facts">
        <dt>Requested dimensions</dt><dd>${esc(requested.widthFt)} ft × ${esc(requested.heightFt)} ft</dd>
        <dt>Estimator-built dimensions</dt><dd>${feet(layout.actualWidthFt)} ft × ${feet(layout.actualHeightFt)} ft (${esc(layout.actualWidthMm)} × ${esc(layout.actualHeightMm)} mm)</dd>
        <dt>Installed modules in this estimate</dt><dd>${panels.totalPanels} total: ${panels.fullPanels} full + ${panels.fillerPanels} filler</dd>
      </dl>
      <p>No spares, cases or wall-quantity multiplier are used. This preview uses the outline’s estimate layout; saved routing calculations may use a different layout. No saved wall or final quote is changed.</p>
      <p><strong>Included:</strong> ${current.included.map(esc).join('; ')}.</p>
      <p><strong>Not modeled:</strong> ${current.exclusions.map(esc).join('; ')}.</p>
      <details><summary>Calculation details and raw values</summary>
        <dl class="estimate-facts">
          <dt>Panels</dt><dd>${money(breakdown.panelCharge)}</dd>
          <dt>Rigging (${breakdown.riggingBlocks} blocks)</dt><dd>${money(breakdown.rigging)}</dd>
          <dt>Event labor</dt><dd>${money(breakdown.laborFlat)}</dd>
          <dt>Gear (${breakdown.gearBlocks} blocks)</dt><dd>${money(breakdown.gear)}</dd>
          <dt>Base</dt><dd>${money(current.base)}</dd>
          <dt>Raw range (USD)</dt><dd>${esc(range.low)} to ${esc(range.high)}</dd>
          <dt>Rate set</dt><dd>${esc(config.version)} (review seed)</dd>
        </dl>
        <p>Currency is formatted to cents for display only. Raw calculation values are retained; this is not a commercial rounding or final-quotation rule.</p>
      </details>`;
  }
  function submit(event) { event.preventDefault(); update(); }
  function reset(event) {
    event.preventDefault();
    for (const [name,value] of [['widthFt',''],['heightFt',''],['screenQuantity','1']]) form.elements.namedItem(name).value=value;
    update();
  }
  form.addEventListener('reset', reset);
  form.addEventListener('input', update);
  form.addEventListener('submit', submit);
  update();
  return { refresh:update, getEstimate:()=>current, destroy() { form.removeEventListener('reset',reset);form.removeEventListener('input',update);form.removeEventListener('submit',submit);current=null; } };
}

/** Config is loaded once from the local review seed, never from a live service. */
export async function startBallparkPreview(document, loadConfig) {
  const form=document.getElementById('ballpark-form'), output=document.getElementById('ballpark-output');
  if (!form || !output) throw new Error('Ballpark preview elements are missing');
  // Prevent default form navigation while configuration is still loading or fails.
  const preventSubmit=event=>event.preventDefault();
  form.addEventListener('submit',preventSubmit);
  output.innerHTML='<p>Loading estimate configuration…</p>';
  try {
    const config=await loadConfig();
    const preview=mountBallparkPreview(form,output,config);
    form.removeEventListener('submit',preventSubmit);
    return preview;
  } catch {
    output.innerHTML='<p role="alert">Estimate unavailable: its configuration could not be loaded. No quote or saved wall has changed.</p>';
    return null;
  }
}
