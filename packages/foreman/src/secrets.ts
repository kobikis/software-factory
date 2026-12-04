import { ONBOARDING_FILES } from "./onboarding.ts";
import type { ConversationMessage, OrderView } from "./orders.ts";
import type { ForemanPorts } from "./ports/index.ts";
import { requiredSecrets } from "./run-recipe.ts";

/** What secrets per Run need from the Foreman. */
export interface RunSecretsContext {
  readonly ports: ForemanPorts;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
}

/**
 * Secrets per Run (ADR-0007). A Target Repo's Run Recipe declares the
 * environment variables its app needs; the host secret store holds a dev value
 * and, for some, a production value of each. Implementer and Verifier Runs get
 * the dev values in their environment, read fresh for every Run. Only secret
 * names ever reach events, the conversation, the Inbox or the Brain.
 */
export interface RunSecrets {
  /** The dev values of the Order's Target Repo's Required secrets, by name, for a Run's environment. */
  devValues(order: OrderView): Promise<Readonly<Record<string, string>>>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createRunSecrets(context: RunSecretsContext): RunSecrets {
  const { ports } = context;

  /** The Required secrets the Target Repo's approved Run Recipe declares, on its default branch. */
  async function declared(targetRepo: string): Promise<readonly string[]> {
    const recipe = await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
    return recipe === undefined ? [] : requiredSecrets(recipe);
  }

  return {
    async devValues(order) {
      const values: Record<string, string> = {};
      const missing: string[] = [];
      try {
        for (const name of await declared(order.targetRepo)) {
          const value = await ports.secretStore.read({ targetRepo: order.targetRepo, name, tier: "dev" });
          if (value === undefined || value === "") missing.push(name);
          else values[name] = value;
        }
      } catch (error) {
        await context.post(order, {
          author: "Factory",
          text: `Couldn't read the Run Recipe's secrets, so the Run starts without them: ${errorText(error)}`,
        });
        return {};
      }
      if (missing.length > 0) {
        await context.post(order, {
          author: "Factory",
          text: `The secret store has no dev value for ${missing.join(", ")}, so the Run starts without it. Add one to the secret store (see the README's "Secrets per Run").`,
        });
      }
      return values;
    },
  };
}
