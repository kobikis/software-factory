import { BrainView } from "./brain-view";

export const dynamic = "force-dynamic";

export default async function BrainIndexPage({ searchParams }: PageProps<"/brain">) {
  const { q } = await searchParams;
  return <BrainView segments={[]} query={typeof q === "string" ? q : undefined} />;
}
