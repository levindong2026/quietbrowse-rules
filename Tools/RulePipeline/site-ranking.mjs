// Site popularity for choosing which Extra (advanced) rules fit advanced.txt (build.mjs).
// Source: the Tranco research list of top sites (https://tranco-list.eu), which combines the
// Chrome UX Report, Cloudflare Radar, Farsight, Majestic and Cisco Umbrella over 30 days. It only
// orders rules; it is not shipped. The list id used is recorded in report.json.
const LATEST = 'https://tranco-list.eu/api/lists/date/latest';

/** Ranking from Tranco CSV text (`rank,domain` per line). `rankOf` gives Infinity for unknown sites. */
export function siteRanking(csv = '', listId = null) {
    const domains = new Map(), labels = new Map();
    for (const line of csv.split(/\r?\n/)) {
        const comma = line.indexOf(','), rank = Number(line.slice(0, comma)), domain = line.slice(comma + 1).trim().toLowerCase();
        if (comma < 1 || !Number.isInteger(rank) || !domain) continue;
        if (!domains.has(domain)) domains.set(domain, rank);
        const label = domain.split('.')[0];
        if (!labels.has(label)) labels.set(label, rank);
    }
    const one = token => {
        // Excluded sites (`~domain`) and regular-expression domains say nothing about popularity.
        const domain = token.trim().toLowerCase().replace(/^\*\./, '');
        if (!domain || domain.startsWith('~') || domain.startsWith('/')) return Infinity;
        // `name.*` applies to every top-level domain of `name`.
        if (domain.endsWith('.*')) return labels.get(domain.slice(0, -2).split('.').pop()) ?? Infinity;
        const parts = domain.split('.');
        for (let i = 0; i < parts.length - 1; i++) {
            const rank = domains.get(parts.slice(i).join('.'));
            if (rank !== undefined) return rank;
        }
        return Infinity;
    };
    return {listId, size: domains.size, rankOf: tokens => tokens.reduce((best, token) => Math.min(best, one(token)), Infinity)};
}

/** Fetches the latest Tranco list (top `size` sites); `fetchText(url)` returns the response text. */
export async function loadSiteRanking(fetchText, size = 50000) {
    const latest = JSON.parse(await fetchText(LATEST));
    if (!/^[A-Z0-9]{4,8}$/.test(latest.list_id ?? '') || latest.available !== true) throw new Error('No Tranco list available');
    const csv = await fetchText(`https://tranco-list.eu/download/${latest.list_id}/${size}`);
    const ranking = siteRanking(csv, latest.list_id);
    if (ranking.size < size / 2) throw new Error(`Tranco list ${latest.list_id} has only ${ranking.size} sites`);
    return ranking;
}
