// R26-B (R25F-04): no PHI / student / member-identifiable data in the OS.
// Aggregate counts only. This validator is the enforceable guardrail:
// forbidden field names anywhere in a payload (nested), plus identifier
// patterns inside free-text strings. It rejects; it never redacts-and-keeps
// (a silently redacted patient name is still a process failure to surface).

const FORBIDDEN_KEYS = new Set([
  "patientname", "patientid", "patientphone", "patientemail", "diagnosis",
  "medicalrecord", "medicalrecordnumber", "mrn", "prescription", "treatmentplan",
  "studentname", "studentid", "rollnumber", "admissionnumber", "parentphone",
  "membername", "memberid", "membershipid", "memberphone", "healthdata",
  "bloodgroup", "aadhaar", "aadhaarnumber", "pannumber", "dateofbirth", "dob",
]);

const PATTERNS: { name: string; re: RegExp }[] = [
  { name: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  // Indian mobile: optional +91/0, then 10 digits starting 6-9, allowing
  // single space/dash separators. Aggregate counts do not look like this.
  // Hex boundaries (R37-C): a digit run inside a sha256/UUID is an id,
  // not a phone/Aadhaar — ticket text legitimately carries hashes.
  { name: "phone number", re: /(?:\+91[\s-]?|(?<![0-9a-fA-F])0)?(?<![0-9a-fA-F])[6-9]\d{4}[\s-]?\d{5}(?![0-9a-fA-F])/ },
  { name: "Aadhaar-like 12-digit number", re: /(?<![0-9a-fA-F])\d{4}[\s-]?\d{4}[\s-]?\d{4}(?![0-9a-fA-F])/ },
  { name: "PAN-like identifier", re: /\b[A-Z]{5}\d{4}[A-Z]\b/ },
];

function scan(value: unknown, path: string, problems: string[]): void {
  if (typeof value === "string") {
    for (const { name, re } of PATTERNS) {
      if (re.test(value)) problems.push(`${path} contains a ${name} — identifiable data must not enter the OS (aggregate only)`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => scan(v, `${path}[${i}]`, problems));
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const norm = k.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (FORBIDDEN_KEYS.has(norm)) {
        problems.push(`${path}.${k} is a forbidden identifiable-data field — aggregate counts only`);
      }
      scan(v, `${path}.${k}`, problems);
    }
  }
}

/** Returns problems (empty = clean). Dates/numbers are not scanned as text. */
export function identifiableDataProblems(payload: unknown): string[] {
  const problems: string[] = [];
  scan(payload, "$", problems);
  return problems;
}

export function assertNoIdentifiableData(payload: unknown): void {
  const problems = identifiableDataProblems(payload);
  if (problems.length) throw new Error(`IDENTIFIABLE_DATA_REJECTED — ${problems.join("; ")}`);
}
