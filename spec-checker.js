const SpecRevision = (() => {
  const datePattern = /(?<![\w/-])(\d{1,2})\s*[/‐‑–—-]\s*(\d{1,2})\s*[/‐‑–—-]\s*(\d{4}|\d{2})(?![\w/-])/g;
  const titleKey = (text) => text.toUpperCase().replace(/[’']/g, "").replace(/[^A-Z0-9]+/g, " ").trim();
  const codeKey = (text) => titleKey(text).replace(/ /g, "");
  const numbered = (code) => /^(SS|SP)\d/.test(code);
  const isListing = (text) => /SUPPLEMENTAL SPECIFICATIONS (?:AND )?SPECIAL PROVISIONS LIST(?:ING)?\b/.test(titleKey(text));

  function datesIn(text) {
    return Array.from(text.matchAll(datePattern), ([raw, month, day, year]) => {
      const yyyy = year.length === 2 ? Number(year) + (Number(year) >= 50 ? 1900 : 2000) : Number(year);
      const date = new Date(Date.UTC(yyyy, Number(month) - 1, Number(day)));
      const valid = date.getUTCFullYear() === yyyy && date.getUTCMonth() + 1 === Number(month) &&
        date.getUTCDate() === Number(day);
      return {raw, iso: valid ? date.toISOString().slice(0, 10) : ""};
    }).filter(({iso}) => iso);
  }

  function normalizeDate(text) {
    return datesIn(text.trim()).find(({raw}) => raw === text.trim())?.iso || "";
  }

  function listingRows(pages) {
    const rows = [];
    for (const page of pages) {
      let row;
      for (const line of page.text.split(/\r?\n/)) {
        if (/^\s*(Date (?:Estimated|Revised)|Page \d+ of)/i.test(line)) break;
        const match = line.match(/^\s*(JOB\s+SP|(?:SS|SP)\s*[-‐‑–—]?\s*\d{2,4}\s*[-‐‑–—]\s*\d+|(?:SS[- ]+)?ERRATA|FHWA\s*[- ]?\s*1273)\b[ \t:.-]*(.*)$/i);
        if (match) {
          row = {number: match[1].trim(), text: match[2], page: page.num};
          rows.push(row);
        } else if (row && line.trim()) {
          row.text += " " + line.trim();
        }
      }
    }
    return rows;
  }

  function matchMaster(row, master) {
    const code = codeKey(row.number).replace(/^SSERRATA$/, "ERRATA");
    const title = titleKey(row.title);
    const sameCode = master.filter((entry) => codeKey(entry.number) === code);
    const exact = sameCode.filter((entry) => title && titleKey(entry.title) === title);
    if (exact.length === 1) return exact[0];
    if (numbered(code) && sameCode.length === 1) return sameCode[0];
    // Some proposal listings use SP for a numbered provision the CSV labels SS.
    const alternate = master.filter((entry) => numbered(code) && numbered(codeKey(entry.number)) &&
      codeKey(entry.number).slice(2) === code.slice(2) && titleKey(entry.title) === title);
    return alternate.length === 1 ? alternate[0] : null;
  }

  function pageHeader(page) {
    const lines = page.text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 22);
    const marker = lines.findIndex((line) => /^(?:ARKANSAS (?:STATE )?(?:HIGHWAY|DEPARTMENT)|SPECIAL PROVISION\b|SUPPLEMENTAL SPECIFICATION\b)/i.test(line));
    const top = lines.slice(0, Math.max(marker, 0)).join("\n");
    const codes = Array.from(top.matchAll(/\b(?:SS|SP)\s*[-‐‑–—]?\s*\d{2,4}\s*[-‐‑–—]\s*\d+\b/gi), (match) => codeKey(match[0]));
    const dates = datesIn(top).sort((a, b) => b.iso.localeCompare(a.iso));
    return {num: page.num, titles: marker < 0 ? [] : lines.slice(marker + 1, marker + 12), codes, top, kind: titleKey(lines.slice(marker + 1, marker + 5).join(" ")), date: dates[0]};
  }

  function headerMatches(header, row, entry) {
    const codes = [codeKey(row.number), codeKey(entry.number)].filter(numbered);
    if (codes.length && header.codes.length) return codes.some((code) => header.codes.includes(code));
    if (codes.length && /\bSPECIAL PROVISION JOB NO\b/.test(header.kind)) return false;
    if (codeKey(row.number) === "JOBSP" && (header.codes.length || /^SUPPLEMENTAL SPECIFICATION\b/.test(header.kind))) return false;
    const titles = [titleKey(row.title), titleKey(entry.title)].filter(Boolean);
    return titles.some((title) => header.titles.some((_, index) =>
      [1, 2, 3, 4].some((count) => titleKey(header.titles.slice(index, index + count).join(" ")) === title)
    )) || (codeKey(entry.number) === "ERRATA" && /\bSS ERRATA\b/.test(titleKey(header.top)));
  }

  function check(pages, master, requested = []) {
    const listing = pages.filter((page) => isListing(page.text));
    const headers = pages.filter((page) => page.text && !isListing(page.text)).map(pageHeader);
    const targets = requested.length ? requested.flatMap((input) => {
      const matches = master.filter((entry) => titleKey(entry.title) === titleKey(input) || codeKey(entry.number) === codeKey(input));
      return matches.length ? matches.map((entry) => ({...entry, text:entry.title})) : [{number:"", text:input}];
    }) : listingRows(listing);
    const seen = new Set();
    const results = [];
    for (const target of targets) {
      const listedDates = datesIn(target.text);
      const row = {...target, title: target.text.replace(datePattern, " ").replace(/[\s.:;,-]+$/, "").trim()};
      const key = [codeKey(row.number), titleKey(row.title), listedDates.map(({iso}) => iso).join(",")].join(":");
      if (seen.has(key)) continue;
      seen.add(key);
      const match = matchMaster(row, master);
      const entry = match || {number: row.number, title: row.title, currentDate: ""};
      const provisionHeaders = headers.filter((header) => headerMatches(header, row, entry));
      const evidence = [...provisionHeaders];
      if (listedDates.length === 1) evidence.unshift({num: row.page, date: listedDates[0]});
      const expected = normalizeDate(entry.currentDate);
      const dated = evidence.filter(({date}) => date);
      const distinctDates = new Set(dated.map(({date}) => date.iso));
      const notes = row.page ? [`Listed on PDF page ${row.page}.`] : [];
      for (const iso of distinctDates) {
        const group = dated.filter(({date}) => date.iso === iso);
        notes.push(`Proposal date ${group[0].date.raw} on PDF page(s) ${[...new Set(group.map(({num}) => num))].join(", ")}.`);
      }
      const undated = evidence.filter(({date}) => !date);
      if (undated.length) notes.push(`No header date read on PDF page(s) ${undated.map(({num}) => num).join(", ")}.`);
      let status;
      if (!match) status = "unknown";
      else if (!expected) status = "noMasterDate";
      else if (listedDates.length > 1 || distinctDates.size > 1) status = "conflict";
      else if (!evidence.length) status = "missing";
      else if (!dated.length || undated.length) status = "noDate";
      else if (dated[0].date.iso === expected) status = "ok";
      else status = dated[0].date.iso < expected ? "outdated" : "different";
      results.push({
        entry, status, note: notes.join(" "), listingPage: row.page,
        listingDates: listedDates.map(({raw}) => raw),
        provisionPages: provisionHeaders.map(({num, date}) => ({page: num, date: date?.raw})),
      });
    }
    return {results, listingPages: listing.map(({num}) => num)};
  }
  return {check, isListing, normalizeDate};
})();

if (typeof module !== "undefined") module.exports = SpecRevision;
