import { InMemoryBrainStore } from "./index.ts";
import { brainContract } from "../testing/brain-contract.ts";

brainContract("InMemoryBrainStore", () => new InMemoryBrainStore());
