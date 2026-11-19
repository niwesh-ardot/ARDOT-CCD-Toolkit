const QuantityCheck = (() => {
  const scheduleHeading = /^\s*SCHEDULE\s+OF\s+ITEMS(?:\s*\(?CONTINUED\)?)?\s*$/im;
  const planHeading = /^\s*SUMMARY\s+OF\s+QUANTIT(?:IES|Y)(?:\s*\(?CONTINUED\)?)?\s*$/im;
  const planStart = /^((?:(?:SP|SS)[\s,.&]*|(?:S5|5S|55|S3|53)[\s,.]*&[\s,.]*)*([A-Z]*\d[A-Z0-9.]*(?:-\d+[A-Z0-9.]*)*))\s+(.+)$/i;
  const scheduleStart = /^\s*(\d{4,6})\s+([A-Z0-9&.]+(?:-\d+)*)\s*[-–—]\s*(.+)$/i;
  const amount = /^(.*?)\s+(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s+([A-Z][A-Z. ]{0,23})$/i;
  const unitAliases = {
    TON: "TON", TONS: "TON", GAL: "GAL", GALS: "GAL", GALLON: "GAL", GALLONS: "GAL",
    LS: "LS", LUMPSUM: "LS", LF: "LF", LNFT: "LF", LNFTS: "LF", LINFT: "LF", LINEARFEET: "LF",
    SF: "SF", SQFT: "SF", SQUAREFEET: "SF", SY: "SY", SQYD: "SY", SQUAREYARDS: "SY",
    CY: "CY", CUYD: "CY", CUBICYARDS: "CY", EA: "EA", EACH: "EA",
    LB: "LB", LBS: "LB", POUND: "LB", POUNDS: "LB", HR: "HR", HOUR: "HR", HOURS: "HR",
  };
  const recognizedUnits = new Set(Object.values(unitAliases));
  const descriptionKey = (value) => value.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  const normalizedCode = (value) => value.toUpperCase().replace(/\.+$/, "")
    .replace(/^(?:(?:SP|SS)[&.]*|(?:S5|5S|55|S3|53)\.*&[&.]*)+(?=\d)/, "");
  const cleanup = (line) => line.replace(/[|│]/g, " ").replace(/\s+/g, " ").trim();

  function readValue(raw) {
    const text = cleanup(raw.replace(/_{2,}.*$/, "").replace(/_/g, " "));
    const fields = text.match(amount);
    if (!fields) return {description: text, quantity: null, unit: ""};
    const unit = fields[3].toUpperCase().replace(/[^A-Z]/g, "");
    return {
      description: fields[1],
      quantity: Number(fields[2].replace(/,/g, "")),
      unit: unitAliases[unit] || unit,
      rawUnit: fields[3].trim(),
      rawQuantity: fields[2],
    };
  }

  function scheduleRows(page) {
    const rows = [];
    let current;
    for (const raw of page.text.split(/\r?\n/)) {
      const line = cleanup(raw);
      const start = line.match(scheduleStart);
      if (start) {
        current = {...readValue(start[3]), line: start[1], rawCode: start[2], code: normalizedCode(start[2]), page};
        rows.push(current);
      } else if (/^\d{4,6}\b/.test(line)) {
        current = null;
        rows.push({line: line.split(/\s/)[0], rawCode: "", code: "", description: line, quantity: null, unit: "", page});
      } else if (/^(?:Section\b|Subtotal\b|Bid Total\b|Page\s+\d|Date (?:Estimated|Revised))/i.test(line)) {
        current = null;
      } else if (current && line) {
        const description = `${current.description} ${line}`;
        if (current.quantity === null) Object.assign(current, readValue(description));
        else current.description = description;
      }
    }
    for (const row of rows) {
      // These are proposal bid instructions, outside the pay-item description.
      row.description = row.description.replace(/\s*[(\[{]?\s*(?:MINIMUM BID\s*\$|UNIT BID AMOUNT\b).*$/i, "").trim();
    }
    return rows;
  }

  function planRows(page) {
    const rows = [];
    const body = page.text.split(planHeading).slice(1).join("\n");
    let current;
    for (const raw of body.split(/\r?\n/)) {
      const line = cleanup(raw);
      if (/^(?:REVISIONS?\b|NOTES?[:\s]|JOB\b|SHEET\s+(?:NO\b|\d))/i.test(line)) break;
      const start = line.match(planStart);
      const continuationValue = start && current?.quantity === null ? readValue(`Item ${line}`) : null;
      const quantityOnly = continuationValue?.description === "Item" && recognizedUnits.has(continuationValue.unit);
      if (start && !quantityOnly) {
        current = {...readValue(start[3]), rawCode: start[1], code: normalizedCode(start[2]), page};
        rows.push(current);
      } else if (current && /[a-z]{3}|\d/i.test(line)) {
        const description = `${current.description} ${line}`;
        if (current.quantity === null) Object.assign(current, readValue(description));
        else current.description = description;
      }
    }
    return rows;
  }

  function compare(proposal, plans) {
    const schedulePages = proposal.filter(({text}) => isSchedule(text));
    const planPages = plans.filter(({text}) => isPlan(text));
    const scheduleGroups = schedulePages.map(scheduleRows);
    const planGroups = planPages.map(planRows);
    const schedule = scheduleGroups.flat();
    const plan = planGroups.flat();
    const unreadPages = [
      ...schedulePages.filter((_, i) => !scheduleGroups[i].length).map(({num}) => `Schedule PDF page ${num}`),
      ...planPages.filter((_, i) => !planGroups[i].length).map(({num}) => `Plans PDF page ${num}`),
    ];
    const rows = [];
    if (!schedule.length || !plan.length) return {schedulePages, planPages, unreadPages, schedule, plan, rows};

    const available = new Set(plan);
    const paired = new Map();
    const sameDescription = (left, right) => descriptionKey(left.description) === descriptionKey(right.description);
    function pairBy(predicate) {
      const proposals = schedule.filter((row) => !paired.has(row));
      for (const proposalRow of proposals) {
        const candidates = [...available].filter((row) => predicate(proposalRow, row));
        if (candidates.length !== 1) continue;
        const [candidate] = candidates;
        if (proposals.filter((row) => predicate(row, candidate)).length !== 1) continue;
        paired.set(proposalRow, candidate);
        available.delete(candidate);
      }
    }
    pairBy((a, b) => a.code && a.code === b.code && sameDescription(a, b));
    pairBy((a, b) => a.code && a.code === b.code);
    pairBy((a, b) => a.code && b.code && sameDescription(a, b));

    const readable = (row) => row.code && Number.isFinite(row.quantity) && row.unit;
    const relates = (a, b) => a.code && (a.code === b.code || sameDescription(a, b));
    for (const a of schedule) {
      const b = paired.get(a);
      const candidates = [...available].filter((row) => relates(a, row));
      let status;
      if (!b) status = !readable(a) ? "Unreadable value" : candidates.length ? "Ambiguous match" : "Schedule only";
      else if (!readable(a) || !readable(b)) status = "Unreadable value";
      else {
        const differences = [];
        if (a.quantity !== b.quantity) differences.push("Quantity");
        if (a.unit !== b.unit) differences.push("Unit");
        if (a.code !== b.code) differences.push("Code");
        if (!sameDescription(a, b)) differences.push("Description");
        status = differences.length ? differences.join(" / ") + (differences.length === 1 ? " differs" : " differ") : "Match";
      }
      rows.push({schedule: a, plan: b, status, candidates: b ? [] : candidates});
    }
    for (const b of available) {
      const status = !readable(b) ? "Unreadable value" :
        schedule.some((a) => !paired.has(a) && relates(a, b)) ? "Ambiguous match" : "Plans only";
      rows.push({plan: b, status, candidates: []});
    }
    return {schedulePages, planPages, unreadPages, schedule, plan, rows};
  }

  // Remove long table rules so OCR reads a grid as text rows.
  function removeTableRules(canvas) {
    const ctx = canvas.getContext("2d");
    const {width, height} = canvas;
    const image = ctx.getImageData(0, 0, width, height);
    const pixels = image.data;
    const dark = new Uint8Array(width * height);
    for (let i = 0; i < dark.length; i++) dark[i] = pixels[i * 4] < 160 && pixels[i * 4 + 1] < 160;
    function eraseRuns(count, length, rowStride, step) {
      for (let row = 0; row < count; row++) {
        let start = 0;
        const offset = row * rowStride;
        for (let position = 0; position <= length; position++) {
          if (position < length && dark[offset + position * step]) continue;
          if (position - start >= length * 0.075) {
            for (let i = start; i < position; i++) {
              const index = 4 * (offset + i * step);
              pixels[index] = pixels[index + 1] = pixels[index + 2] = 255;
            }
          }
          start = position + 1;
        }
      }
    }
    eraseRuns(height, width, width, 1);
    eraseRuns(width, height, 1, width);
    ctx.putImageData(image, 0, 0);
  }

  const isPlan = (text) => planHeading.test(text);
  function isSchedule(text) {
    if (/\bITEM\s+CODE\s+AND\s+DESCRIPTION\b/i.test(text) && /\bESTIMATED\b/i.test(text) && /\bUNIT\s+BID\b/i.test(text)) return true;
    return scheduleHeading.test(text) && !/PROPOSAL DOCUMENTS\s+AND\s+SCHEDULE OF ITEMS/i.test(text);
  }
  function preferTableText(native, scanned, plansOnly = false) {
    const heading = plansOnly ? isPlan : isSchedule;
    const extract = plansOnly ? planRows : scheduleRows;
    if (!heading(scanned)) return false;
    if (!heading(native)) return true;
    const quality = (text) => {
      const rows = extract({text});
      const readable = rows.filter(({code, quantity, unit}) => code && Number.isFinite(quantity) && unit).length;
      return [readable, rows.length];
    };
    const [nativeReadable, nativeRows] = quality(native);
    const [ocrReadable, ocrRows] = quality(scanned);
    return ocrReadable > nativeReadable || (ocrReadable === nativeReadable && ocrRows > nativeRows);
  }
  return {compare, removeTableRules, isPlan, isSchedule, preferTableText};
})();

if (typeof module !== "undefined") module.exports = QuantityCheck;
