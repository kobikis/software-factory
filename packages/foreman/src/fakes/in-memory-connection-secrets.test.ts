import { InMemoryConnectionSecrets } from "./index.ts";
import { connectionSecretsContract } from "../testing/connection-secrets-contract.ts";

connectionSecretsContract("InMemoryConnectionSecrets", () => ({ secrets: new InMemoryConnectionSecrets() }));
