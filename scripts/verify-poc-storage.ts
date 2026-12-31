import { randomUUID } from "node:crypto";
import { digest } from "../src/modules/pocs/archive";
import { putFile, getFile } from "../src/modules/pocs/storage";
const bytes = Buffer.from(`Synthetic PACT storage probe ${randomUUID()}`), sha256 = digest(bytes);
await putFile(sha256, bytes);
if (!(await getFile(sha256)).equals(bytes)) throw new Error("POC storage round trip failed");
console.log("POC storage write/read checksum verified. One synthetic probe object was retained.");
