// Prints which zone code the Assistant's image will hold, for `make assistant-image` to label it with.
// The factory compares the label with the same hash of its own copy when the container starts (zone-code.ts).
import { zoneCode } from "../packages/assistant/src/factory/zone-code.ts";

console.log(zoneCode());
