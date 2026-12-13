// Scanning with eSCL (AirScan), the standard network scan protocol the Brother speaks over plain HTTP.

export interface ScanOptions {
  color: boolean;
  /** both sides of each page (only the document feeder can do this) */
  duplex: boolean;
  dpi?: number;
}
export interface ScanResult {
  /** One PDF per piece the scanner returned (merged into one by the caller). */
  documents: Buffer[];
  source: "Platen" | "Feeder";
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export class ScanError extends Error {}

const NS = `xmlns:pwg="http://www.pwg.org/schemas/2010/12/sm" xmlns:scan="http://schemas.hp.com/imaging/escl/2011/05/03"`;

export function scanSettings(opts: ScanOptions, source: "Platen" | "Feeder"): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<scan:ScanSettings ${NS}>
<pwg:Version>2.62</pwg:Version>
<pwg:ScanRegions><pwg:ScanRegion><pwg:ContentRegionUnits>escl:ThreeHundredthsOfInches</pwg:ContentRegionUnits><pwg:XOffset>0</pwg:XOffset><pwg:YOffset>0</pwg:YOffset><pwg:Width>2480</pwg:Width><pwg:Height>3508</pwg:Height></pwg:ScanRegion></pwg:ScanRegions>
<pwg:InputSource>${source}</pwg:InputSource>
<scan:ColorMode>${opts.color ? "RGB24" : "Grayscale8"}</scan:ColorMode>
<scan:XResolution>${opts.dpi ?? 300}</scan:XResolution><scan:YResolution>${opts.dpi ?? 300}</scan:YResolution>
<pwg:DocumentFormat>application/pdf</pwg:DocumentFormat>${source === "Feeder" && opts.duplex ? "\n<scan:Duplex>true</scan:Duplex>" : ""}
</scan:ScanSettings>`;
}

/** Is there paper in the document feeder? null if the scanner didn't say. */
export async function feederLoaded(host: string, fetchFn: Fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchFn(`http://${host}/eSCL/ScannerStatus`, { signal: AbortSignal.timeout(8000) });
    const xml = await res.text();
    if (/ScannerAdfLoaded/.test(xml)) return true;
    if (/ScannerAdfEmpty/.test(xml)) return false;
    return null;
  } catch {
    return null;
  }
}

export async function scan(host: string, opts: ScanOptions, fetchFn: Fetch = fetch): Promise<ScanResult> {
  const feeder = (await feederLoaded(host, fetchFn)) === true;
  const source = feeder ? "Feeder" : "Platen";
  let res: Response;
  try {
    res = await fetchFn(`http://${host}/eSCL/ScanJobs`, { method: "POST", headers: { "Content-Type": "text/xml" }, body: scanSettings(opts, source), signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new ScanError(`couldn't reach the scanner (${(err as Error).name})`);
  }
  if (res.status === 503) throw new ScanError("the scanner is busy; try again in a minute");
  const where = res.headers.get("location");
  if (res.status !== 201 || !where) throw new ScanError(`the scanner refused the job (HTTP ${res.status})`);
  const job = new URL(where, `http://${host}`).pathname.replace(/\/$/, "");

  const documents: Buffer[] = [];
  for (let i = 0; i < 100; i++) {
    let doc: Response;
    try {
      doc = await fetchFn(`http://${host}${job}/NextDocument`, { signal: AbortSignal.timeout(180_000) });
    } catch (err) {
      throw new ScanError(`the scan didn't finish (${(err as Error).name})`);
    }
    if (doc.status === 404) break; // no more pages
    if (!doc.ok) throw new ScanError(`the scanner stopped (HTTP ${doc.status})`);
    documents.push(Buffer.from(await doc.arrayBuffer()));
    if (source === "Platen") break; // the glass holds one page
  }
  if (!documents.length) throw new ScanError("the scanner returned no pages (is there paper on the glass or in the feeder?)");
  return { documents, source };
}
