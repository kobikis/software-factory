"use client";

import type {
  AssistantSkill,
  BuiltInSkillView,
  FactorySkill,
  LibrarySkill,
  SkillFileChange,
  SkillLibraryName,
  SkillLibraryView,
  SkillReview,
  SkillUpdate,
} from "@software-factory/foreman";
import {
  crowdedAssistantSkills,
  crowdedSkillAudiences,
  EVERYONE,
  LESSON_AUDIENCE_LABELS,
  LESSON_AUDIENCES,
  shortSkillVersion,
  SKILL_LIBRARY_LABELS,
  SKILLS_PER_AUDIENCE_WARNING,
} from "@software-factory/foreman/client";
import { Ellipsis, ExternalLink, Lock, Plus, TriangleAlert, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { CollapseButton } from "@/components/collapse-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageDiff } from "@/components/page-diff";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SECTIONS_COLLAPSED_KEY, useCollapsed } from "@/hooks/use-collapsed";
import { showToast } from "@/lib/show-toast";
import { cn } from "@/lib/utils";
import { connectionRequest } from "../connections/request";

type Audience = FactorySkill["audience"][number];

/** Everyone first, then each kind of Run, Role and Lens, as lessons are aimed. */
const AUDIENCES: readonly Audience[] = [EVERYONE, ...LESSON_AUDIENCES.filter((audience) => audience !== EVERYONE)];

/** Where a library Skill's routes are: `/api/skills/<library>/<name>`. */
function skillPath(skill: { readonly library: SkillLibraryName; readonly name: string }): string {
  return `/api/skills/${skill.library}/${encodeURIComponent(skill.name)}`;
}

/** What a Skill is to the other library: it stays where it was added. */
const ONE_LIBRARY = "A Skill is in one library and stays there. To use it on the other side, add it there too: each copy has its own version, switch and updates.";

/**
 * Factory settings' Factory skills: Add skill, each Factory skill with its
 * switch and who it's for, and the Built-in skills. Assistant skills are on
 * Assistant settings; the two libraries share nothing.
 */
export function FactorySkills({ view }: { view: Pick<SkillLibraryView, "factory" | "builtIns"> }) {
  return (
    <LibrarySection library="factory" summary={librarySummary(view.factory)} description={<>They reach factory Runs only: turn each on for the agents it helps. {ONE_LIBRARY}</>}>
      <CrowdedAudiences skills={view.factory} />
      {view.factory.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No Factory skills yet. One you add stays off until you choose who it&apos;s for and enable it.</p>
      ) : (
        <ul aria-label={SKILL_LIBRARY_LABELS.factory} className="m-0 flex list-none flex-col gap-3 p-0">
          {view.factory.map((skill) => (
            <SkillRow key={`${skill.name}@${skill.version}`} skill={skill} />
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-1 border-t border-border-subtle pt-3">
        <h3 id="built-in-heading" className="m-0 text-sm font-semibold">
          Built-in skills
        </h3>
        <p className="m-0 text-xs leading-relaxed text-muted-foreground">
          Matt Pocock&apos;s pack, which ships with the factory&apos;s sandbox image: they change only with the image. The process skills are always
          on. Disabling a Role-pack skill takes it out of the Implementers&apos; Role packs only; it stays installed, so process skills that call on it
          still work.
        </p>
      </div>
      <ul aria-label="Built-in skills" className="m-0 flex list-none flex-col gap-2 p-0">
        {view.builtIns.map((skill) => (
          <BuiltInRow key={skill.name} skill={skill} />
        ))}
      </ul>
    </LibrarySection>
  );
}

/** Assistant settings' Assistant skills: Add skill, and each Assistant skill with its switch. */
export function AssistantSkills({ view }: { view: Pick<SkillLibraryView, "assistant"> }) {
  return (
    <LibrarySection
      library="assistant"
      summary={librarySummary(view.assistant)}
      description={
        <>
          They reach Assistant Tasks only, and the Enable switch alone decides whether the Assistant gets one. The Assistant has no shell, so a Skill
          that runs code can&apos;t be one. {ONE_LIBRARY}
        </>
      }
    >
      <CrowdedAssistant skills={view.assistant} />
      {view.assistant.length === 0 ? (
        <p className="m-0 text-sm text-muted-foreground">No Assistant skills yet. One you add stays off until you enable it.</p>
      ) : (
        <ul aria-label={SKILL_LIBRARY_LABELS.assistant} className="m-0 flex list-none flex-col gap-3 p-0">
          {view.assistant.map((skill) => (
            <SkillRow key={`${skill.name}@${skill.version}`} skill={skill} />
          ))}
        </ul>
      )}
    </LibrarySection>
  );
}

/** One library's card: its name, what it reaches, Add skill, then its Skills. Every change is one Brain commit. */
function LibrarySection({ library, summary, description, children }: { library: SkillLibraryName; summary: string; description: ReactNode; children: ReactNode }) {
  const id = `${library}-skills`;
  const [collapsed, setCollapsed] = useCollapsed(SECTIONS_COLLAPSED_KEY, id);
  return (
    <section id={id} aria-labelledby={`${id}-heading`} className="flex scroll-mt-4 flex-col gap-3 rounded-xl border border-border-subtle bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-1.5">
          <CollapseButton name={SKILL_LIBRARY_LABELS[library]} collapsed={collapsed} controls={`${id}-body`} onChange={setCollapsed} />
          <div className="flex max-w-[600px] min-w-0 flex-col gap-1">
            <h2 id={`${id}-heading`} className="m-0 text-sm font-semibold">
              {SKILL_LIBRARY_LABELS[library]}
            </h2>
            <p className="m-0 text-xs leading-relaxed text-muted-foreground">{collapsed ? summary : description}</p>
          </div>
        </div>
        <AddSkill library={library} />
      </div>
      <div id={`${id}-body`} hidden={collapsed} className="flex flex-col gap-3">
        {children}
      </div>
    </section>
  );
}

/** Where this browser remembers which Skill cards the owner collapsed, as `<library>/<name>`. */
const SKILLS_COLLAPSED_KEY = "sf.skills.collapsed";

/** A collapsed library's one line: how many Skills, and how many are enabled. */
function librarySummary(skills: readonly { readonly enabled: boolean }[]): string {
  if (skills.length === 0) return "No Skills";
  const enabled = skills.filter((skill) => skill.enabled).length;
  return `${skills.length === 1 ? "1 Skill" : `${skills.length} Skills`} · ${enabled} enabled`;
}

/** A warning for each factory audience with more than 20 Factory skills on: their descriptions are in every prompt for it. */
function CrowdedAudiences({ skills }: { skills: readonly FactorySkill[] }) {
  const crowded = crowdedSkillAudiences(skills);
  if (crowded.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {crowded.map(({ audience, label, count }) => (
        <TooMany key={audience}>
          More than {SKILLS_PER_AUDIENCE_WARNING} Skills are on for one audience: {label} ({count}). Each enabled Skill&apos;s description is in every
          prompt for its audience, which costs tokens; disable the ones it doesn&apos;t need.
        </TooMany>
      ))}
    </div>
  );
}

/** A warning when more than 20 Assistant skills are on: their descriptions are in every Task's prompt. */
function CrowdedAssistant({ skills }: { skills: readonly AssistantSkill[] }) {
  const count = crowdedAssistantSkills(skills);
  if (count === undefined) return null;
  return (
    <TooMany>
      More than {SKILLS_PER_AUDIENCE_WARNING} Assistant skills are on ({count}). Each enabled Skill&apos;s description is in every Task&apos;s prompt,
      which costs tokens; disable the ones the Assistant doesn&apos;t need.
    </TooMany>
  );
}

function TooMany({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="m-0 flex items-start gap-2 rounded-lg border border-border-subtle p-3 text-xs">
      <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** A Built-in skill: a process skill locked on, saying why; a Role-pack skill with its Enable switch. */
function BuiltInRow({ skill }: { skill: BuiltInSkillView }) {
  const id = useId();
  return (
    <li aria-labelledby={`${id}-name`} aria-describedby={`${id}-why`} className="flex flex-wrap items-start justify-between gap-2 text-sm">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span id={`${id}-name`} className="font-mono text-xs font-medium">
          {skill.name}
        </span>
        <span id={`${id}-why`} className="text-xs text-muted-foreground">
          {skill.enabled ? skill.why : `Disabled: out of the Role packs of ${skill.roles.join(", ")} Implementers. Process skills that call on it still work.`}
        </span>
      </div>
      {skill.locked ? (
        <Badge variant="outline">
          <Lock aria-hidden />
          Always on
        </Badge>
      ) : (
        <EnableSwitch skill={{ ...skill, library: "factory" }} />
      )}
    </li>
  );
}

/** One Skill in a library: what it is, its Enable switch, its menu, and for a Factory skill who it's for. */
function SkillRow({ skill }: { skill: LibrarySkill }) {
  const id = useId();
  const [collapsed, setCollapsed] = useCollapsed(SKILLS_COLLAPSED_KEY, `${skill.library}/${skill.name}`);
  return (
    <li>
      <article aria-labelledby={`${id}-name`} className="flex flex-col gap-3 rounded-lg border border-border-subtle p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-1.5">
            <CollapseButton name={skill.name} collapsed={collapsed} controls={`${id}-body`} onChange={setCollapsed} />
            <div className="flex min-w-0 flex-col gap-1">
              <h3 id={`${id}-name`} className="m-0 font-mono text-sm font-semibold">
                {skill.name}
              </h3>
              <div id={`${id}-body`} hidden={collapsed} className="flex flex-col gap-1">
                <p className="m-0 text-xs leading-relaxed text-muted-foreground">{skill.description}</p>
                <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    Version <code title={skill.version}>{shortSkillVersion(skill.version)}</code>
                  </span>
                  <span aria-hidden>·</span>
                  {skill.source.kind === "upload" ? (
                    <span title={`Content hash sha256:${skill.source.hash}`}>Uploaded</span>
                  ) : (
                    <a href={skill.source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-link hover:underline">
                      {skill.source.repo}
                      {skill.source.path ? `/${skill.source.path}` : ""}
                      <ExternalLink aria-hidden className="size-3" />
                    </a>
                  )}
                  <span aria-hidden>·</span>
                  <span>{skill.files.length === 1 ? "1 file" : `${skill.files.length} files`}</span>
                  {skill.runsCode && <Badge variant="secondary">has scripts</Badge>}
                </p>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <EnableSwitch skill={skill} />
            <SkillMenu skill={skill} />
          </div>
        </div>
        {skill.library === "factory" && !collapsed && <TurnOnFor skill={skill} />}
      </article>
    </li>
  );
}

/** The Enable switch of a library Skill or a Role-pack Built-in skill (a Factory skill). */
function EnableSwitch({ skill }: { skill: { readonly library: SkillLibraryName; readonly name: string; readonly enabled: boolean } }) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const id = useId();
  async function toggle() {
    setSending(true);
    const answer = await connectionRequest("PUT", `${skillPath(skill)}/enabled`, { enabled: !skill.enabled });
    setSending(false);
    if (!answer.ok) {
      showToast({ kind: "error", title: `${skill.name} wasn't changed`, description: answer.error });
      return;
    }
    showToast({ kind: "success", title: `${skill.name} ${skill.enabled ? "disabled" : "enabled"}` });
    router.refresh();
  }
  return (
    <div className="flex items-center gap-2">
      <span id={`${id}-state`} className="text-xs text-muted-foreground">
        {skill.enabled ? "Enabled" : "Disabled"}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={skill.enabled}
        aria-label={`Enable ${skill.name}`}
        aria-describedby={`${id}-state`}
        disabled={sending}
        onClick={toggle}
        className={cn(
          "relative inline-flex h-5 w-9 flex-none items-center rounded-full border border-border transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50",
          skill.enabled ? "bg-primary" : "bg-muted",
        )}
      >
        <span aria-hidden className={cn("block size-4 rounded-full bg-background shadow-sm transition-transform", skill.enabled ? "translate-x-4" : "translate-x-0.5")} />
      </button>
    </div>
  );
}

/** The "Turn on for" editor of a Factory skill: which factory agents it reaches. */
function TurnOnFor({ skill }: { skill: FactorySkill }) {
  const router = useRouter();
  const [factory, setFactory] = useState<readonly Audience[]>(skill.audience);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const changed = factory.length !== skill.audience.length || factory.some((value) => !skill.audience.includes(value));

  function toggle(audience: Audience, on: boolean) {
    setFactory((current) => (on ? [...current, audience] : current.filter((value) => value !== audience)));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    const answer = await connectionRequest("PUT", `${skillPath(skill)}/audience`, { audience: factory });
    setSending(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    showToast({ kind: "success", title: `Saved who ${skill.name} is for` });
    router.refresh();
  }

  return (
    <form onSubmit={save} aria-label={`Turn on ${skill.name} for`} className="flex flex-col gap-2 border-t border-border-subtle pt-3">
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-xs font-semibold">Turn on for</legend>
        <div role="group" aria-label="Factory agents" className="flex flex-wrap gap-1.5">
          {AUDIENCES.map((audience) => (
            <label
              key={audience}
              className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs text-muted-foreground select-none hover:text-foreground has-checked:border-primary has-checked:bg-primary/15 has-checked:font-medium has-checked:text-foreground has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50"
            >
              <input type="checkbox" className="size-3.5 accent-primary" checked={factory.includes(audience)} onChange={(e) => toggle(audience, e.target.checked)} />
              {LESSON_AUDIENCE_LABELS[audience]}
            </label>
          ))}
        </div>
      </fieldset>
      {error !== undefined && (
        <p role="alert" className="m-0 text-xs text-destructive">
          {error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" variant="outline" disabled={!changed || sending}>
          Save who it&apos;s for
        </Button>
      </div>
    </form>
  );
}

type AddFrom = "github" | "upload";

/** What an upload sends: a zip, or a folder's files by their paths, each as base64. */
type UploadBody = { readonly zip: string } | { readonly files: readonly { readonly path: string; readonly content: string }[] };

/**
 * + Add skill, into the library whose card it's on: paste a GitHub link or
 * upload a folder or a zip; review what it holds; save it disabled (a Factory skill
 * for nobody). The factory unpacks a zip on its own side, so the browser only
 * sends bytes.
 */
function AddSkill({ library }: { library: SkillLibraryName }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<AddFrom>("github");
  const [link, setLink] = useState("");
  /** The link as the owner reviewed it, which the library keeps to check for updates on the same branch. */
  const [reviewedLink, setReviewedLink] = useState("");
  const [upload, setUpload] = useState<UploadBody | undefined>();
  const [review, setReview] = useState<SkillReview | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  function clear() {
    setLink("");
    setUpload(undefined);
    setReview(undefined);
    setError(undefined);
  }

  function reset(next: boolean) {
    setOpen(next);
    if (!next) {
      setFrom("github");
      clear();
    }
  }

  async function ask(body: object) {
    setBusy(true);
    setError(undefined);
    setReview(undefined);
    const answer = await connectionRequest<{ review: SkillReview }>("POST", "/api/skills/review", { library, ...body });
    setBusy(false);
    if (!answer.ok) setError(answer.error);
    else setReview(answer.review);
  }

  async function fetchReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setReviewedLink(link.trim());
    await ask({ link });
  }

  async function reviewUpload(files: FileList | null, kind: "zip" | "folder") {
    if (files === null || files.length === 0) return;
    setUpload(undefined);
    setReview(undefined);
    const body = await uploadBody(files, kind);
    setUpload(body);
    await ask({ upload: body });
  }

  async function save() {
    if (review === undefined) return;
    setBusy(true);
    setError(undefined);
    const body =
      review.source.kind === "upload" ? { upload, hash: review.version } : { link: reviewedLink || review.source.url, commit: review.version };
    const answer = await connectionRequest<{ skill: LibrarySkill }>("POST", "/api/skills", { library: review.library, ...body });
    setBusy(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    showToast({
      kind: "success",
      title: `${review.name} added to ${SKILL_LIBRARY_LABELS[review.library]}`,
      description: review.library === "factory" ? "It's disabled: choose who it's for, then enable it." : "It's disabled: enable it when the Assistant should have it.",
    });
    reset(false);
    router.refresh();
  }

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus aria-hidden className="size-3.5" />
          Add skill
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[640px]">
        <DialogTitle>Add a skill to {SKILL_LIBRARY_LABELS[library]}</DialogTitle>
        <DialogDescription>
          From GitHub, or a folder or a zip you upload, with exactly one SKILL.md. You review every file before anything is saved.{" "}
          {library === "factory" ? "Factory skills reach factory Runs, by audience." : "Assistant skills reach Assistant Tasks; nothing that runs code."}
        </DialogDescription>
        <SegmentedControl
          label="Add from"
          choices={[
            { value: "github", label: "GitHub" },
            { value: "upload", label: "Upload" },
          ]}
          value={from}
          onChange={(next) => {
            setFrom(next);
            clear();
          }}
        />
        {from === "github" ? (
          <form onSubmit={fetchReview} aria-label="GitHub link" className="flex flex-col gap-2">
            <p className="m-0 text-xs text-muted-foreground">
              A link to a repo, or a folder in one. The factory reads it with its own GitHub access, so private repos work.
            </p>
            <Label>
              GitHub link
              <Input
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="https://github.com/owner/repo/tree/main/skills/name"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={error !== undefined && review === undefined}
                aria-describedby={error !== undefined ? `${id}-error` : undefined}
              />
            </Label>
            <div>
              <Button type="submit" size="sm" variant="outline" disabled={busy || link.trim() === ""}>
                Review
              </Button>
            </div>
          </form>
        ) : (
          <div role="group" aria-label="Upload" className="flex flex-col gap-2">
            <p className="m-0 text-xs text-muted-foreground">
              The factory unpacks a zip on its own side, and refuses one with links, absolute paths or &quot;..&quot; paths. Choosing a file reviews it.
            </p>
            <div className="flex flex-wrap gap-2">
              <UploadPicker label="Choose a zip" accept=".zip,application/zip" disabled={busy} onPick={(files) => reviewUpload(files, "zip")} />
              <UploadPicker label="Choose a folder" folder disabled={busy} onPick={(files) => reviewUpload(files, "folder")} />
            </div>
          </div>
        )}
        {error !== undefined && (
          <p id={`${id}-error`} role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
        {review !== undefined && <ReviewScreen review={review} />}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button size="sm" disabled={busy || review === undefined} onClick={save}>
            Save skill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A Skill's menu: Check for update (a GitHub Skill) or Upload new version (an
 * uploaded one), and Remove. Each opens its own dialog; nothing changes until
 * the owner approves or confirms there.
 */
function SkillMenu({ skill }: { skill: LibrarySkill }) {
  const [open, setOpen] = useState<"update" | "remove" | undefined>();
  const fromGitHub = skill.source.kind === "github";
  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={`${skill.name} menu`}>
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setOpen("update")}>{fromGitHub ? "Check for update" : "Upload new version"}</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={() => setOpen("remove")}>
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {open === "update" && <UpdateSkill skill={skill} onClose={() => setOpen(undefined)} />}
      {open === "remove" && <RemoveSkill skill={skill} onClose={() => setOpen(undefined)} />}
    </>
  );
}

/**
 * Check for update or Upload new version: the new version compared with the
 * saved one, file by file, and Approve update. A GitHub Skill is checked as
 * the dialog opens; an uploaded one once the owner chooses the upload.
 */
function UpdateSkill({ skill, onClose }: { skill: LibrarySkill; onClose: () => void }) {
  const router = useRouter();
  const fromGitHub = skill.source.kind === "github";
  const path = `${skillPath(skill)}/update`;
  const [update, setUpdate] = useState<SkillUpdate | undefined>();
  const [upload, setUpload] = useState<UploadBody | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(fromGitHub);

  async function check(body: object) {
    setBusy(true);
    setError(undefined);
    setUpdate(undefined);
    const answer = await connectionRequest<{ update: SkillUpdate }>("POST", path, body);
    setBusy(false);
    if (!answer.ok) setError(answer.error);
    else setUpdate(answer.update);
  }

  // A GitHub Skill is checked as the dialog opens; checking saves nothing, so checking twice is harmless.
  useEffect(() => {
    if (!fromGitHub) return;
    let open = true;
    void connectionRequest<{ update: SkillUpdate }>("POST", path, {}).then((answer) => {
      if (!open) return;
      setBusy(false);
      if (!answer.ok) setError(answer.error);
      else setUpdate(answer.update);
    });
    return () => {
      open = false;
    };
  }, [fromGitHub, path]);

  async function checkUpload(files: FileList | null, kind: "zip" | "folder") {
    if (files === null || files.length === 0) return;
    const body = await uploadBody(files, kind);
    setUpload(body);
    await check({ upload: body });
  }

  async function approve() {
    if (update === undefined) return;
    setBusy(true);
    setError(undefined);
    const body = fromGitHub ? { commit: update.review.version } : { upload, hash: update.review.version };
    const answer = await connectionRequest<{ skill: LibrarySkill }>("POST", `${path}/approve`, body);
    setBusy(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    showToast({
      kind: "success",
      title: `${skill.name} updated to version ${shortSkillVersion(update.review.version)}`,
      description: skill.library === "factory" ? "It keeps whether it's enabled and who it's for." : "It keeps whether it's enabled.",
    });
    onClose();
    router.refresh();
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-[720px]">
        <DialogTitle>{fromGitHub ? `Check ${skill.name} for an update` : `Upload a new version of ${skill.name}`}</DialogTitle>
        <DialogDescription>
          {fromGitHub
            ? "The factory reads the newest commit of the link it was added from and shows what changed since the saved one."
            : "Upload a folder or a zip with its SKILL.md, as when you added it, to see what changed."}{" "}
          Nothing changes until you approve. Runs and Tasks already going keep the version they started with.
        </DialogDescription>
        {!fromGitHub && (
          <div role="group" aria-label="Upload" className="flex flex-wrap gap-2">
            <UploadPicker label="Choose a zip" accept=".zip,application/zip" disabled={busy} onPick={(files) => checkUpload(files, "zip")} />
            <UploadPicker label="Choose a folder" folder disabled={busy} onPick={(files) => checkUpload(files, "folder")} />
          </div>
        )}
        {busy && update === undefined && (
          <p role="status" className="m-0 text-sm text-muted-foreground">
            {fromGitHub ? "Checking GitHub…" : "Reading the upload…"}
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
        {update !== undefined && <UpdateComparison update={update} />}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" size="sm">
              Cancel
            </Button>
          </DialogClose>
          <Button size="sm" disabled={busy || update === undefined || update.upToDate} onClick={approve}>
            Approve update
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const CHANGE_LABELS: Readonly<Record<SkillFileChange["change"], string>> = { added: "added", removed: "removed", changed: "changed" };

/** What an update changes: the versions, and each file that differs, line by line. */
function UpdateComparison({ update }: { update: SkillUpdate }) {
  const { review } = update;
  const files = (count: number) => (count === 1 ? "1 file" : `${count} files`);
  return (
    <section aria-label="Comparison" className="flex flex-col gap-3 text-sm">
      <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>
          Version <code title={update.from}>{shortSkillVersion(update.from)}</code> → <code title={review.version}>{shortSkillVersion(review.version)}</code>
        </span>
        {review.source.kind === "github" && (
          <a href={review.source.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-link hover:underline">
            On GitHub
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
      </p>
      {update.upToDate ? (
        <p role="status" className="m-0 text-muted-foreground">
          Up to date: this is the version the library has.
        </p>
      ) : (
        <p className="m-0 text-muted-foreground">
          {files(update.changes.length)} changed, {files(update.unchanged)} the same.
        </p>
      )}
      {update.changes.length > 0 && (
        <ul aria-label="Changed files" className="m-0 flex list-none flex-col gap-3 p-0">
          {update.changes.map((change) => (
            <li key={change.path} aria-label={`${change.path} ${CHANGE_LABELS[change.change]}`}>
              {change.lines !== undefined ? (
                <PageDiff path={change.path} lines={change.lines} badges={<ChangeBadges change={change} />} />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle px-4 py-2 text-xs">
                  <code>{change.path}</code>
                  <span className="flex items-center gap-1.5 text-muted-foreground">
                    Not text, or too long to compare line by line
                    <ChangeBadges change={change} />
                  </span>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ChangeBadges({ change }: { change: SkillFileChange }) {
  return (
    <>
      {change.runsCode && <Badge variant="destructive">runs code</Badge>}
      <Badge variant="outline">{CHANGE_LABELS[change.change]}</Badge>
    </>
  );
}

/** Remove, after the owner confirms: one Brain commit, so git keeps the Skill's history. */
function RemoveSkill({ skill, onClose }: { skill: LibrarySkill; onClose: () => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [sending, setSending] = useState(false);

  async function remove() {
    setSending(true);
    setError(undefined);
    const answer = await connectionRequest("DELETE", skillPath(skill), {});
    setSending(false);
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    showToast({ kind: "success", title: `${skill.name} removed from ${SKILL_LIBRARY_LABELS[skill.library]}`, description: "Git keeps it in the Brain's history." });
    onClose();
    router.refresh();
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogTitle>Remove {skill.name}?</DialogTitle>
        <DialogDescription>
          It leaves {SKILL_LIBRARY_LABELS[skill.library]} in one Brain commit, so git keeps its history. No {skill.library === "factory" ? "Run" : "Task"}{" "}
          that starts after gets it; those already going keep the version they started with.
        </DialogDescription>
        {error !== undefined && (
          <p role="alert" className="m-0 text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" disabled={sending} onClick={remove}>
            Remove skill
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** An upload as the Skills routes take it: a zip, or a folder's files by their paths. */
async function uploadBody(files: FileList, kind: "zip" | "folder"): Promise<UploadBody> {
  return kind === "zip"
    ? { zip: await base64Of(files[0]!) }
    : { files: await Promise.all([...files].map(async (file) => ({ path: file.webkitRelativePath || file.name, content: await base64Of(file) }))) };
}

/** A file picker styled as a button, for a zip or, with `folder`, a whole folder. */
function UploadPicker({ label, accept, folder, disabled, onPick }: { label: string; accept?: string; folder?: boolean; disabled: boolean; onPick: (files: FileList | null) => void }) {
  return (
    <label
      className={cn(
        "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-sm font-medium hover:bg-accent has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
        disabled && "pointer-events-none opacity-50",
      )}
    >
      <Upload aria-hidden className="size-3.5" />
      {label}
      <input
        type="file"
        className="sr-only"
        disabled={disabled}
        {...(accept !== undefined && { accept })}
        {...(folder && { webkitdirectory: "", directory: "" })}
        onChange={(event) => {
          onPick(event.target.files);
          event.target.value = "";
        }}
      />
    </label>
  );
}

/** A file's bytes as base64, for the JSON the Skills routes take. */
async function base64Of(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** What the owner reviews before saving: the Skill's name, description, source, commit or content hash, and every file. */
function ReviewScreen({ review }: { review: SkillReview }) {
  return (
    <section aria-label="Review" className="flex flex-col gap-3 rounded-lg border border-border-subtle p-4 text-sm">
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <dt className="text-muted-foreground">Library</dt>
        <dd className="m-0">{SKILL_LIBRARY_LABELS[review.library]}</dd>
        <dt className="text-muted-foreground">Name</dt>
        <dd className="m-0 font-mono">{review.name}</dd>
        <dt className="text-muted-foreground">Description</dt>
        <dd className="m-0">{review.description}</dd>
        <dt className="text-muted-foreground">Source</dt>
        {review.source.kind === "upload" ? (
          <dd className="m-0">Uploaded</dd>
        ) : (
          <dd className="m-0 break-all">
            <a href={review.source.url} target="_blank" rel="noreferrer" className="text-link hover:underline">
              {review.source.url}
            </a>
          </dd>
        )}
        <dt className="text-muted-foreground">{review.source.kind === "upload" ? "Content hash" : "Commit"}</dt>
        <dd className="m-0 font-mono text-xs break-all">{review.version}</dd>
      </dl>
      {review.runsCode && (
        <p role="note" className="m-0 flex items-start gap-2 text-xs">
          <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          Some files run code. Factory agents can run them in their sandboxes.
        </p>
      )}
      <ul aria-label="Files" className="m-0 flex list-none flex-col gap-1 p-0">
        {review.files.map((file) => (
          <li key={file.path} className="flex flex-wrap items-center justify-between gap-2">
            <code className="text-xs">{file.path}</code>
            <span className="flex items-center gap-2 text-xs text-muted-foreground">
              {file.runsCode && <Badge variant="destructive">runs code</Badge>}
              {file.size.toLocaleString()} bytes
            </span>
          </li>
        ))}
      </ul>
      {review.skipped.length > 0 && (
        <p className="m-0 text-xs text-muted-foreground">
          Not saved ({review.source.kind === "upload" ? "dot-files and files outside the SKILL.md's folder" : "dot-files"}): {review.skipped.join(", ")}
        </p>
      )}
      <p className="m-0 text-xs text-muted-foreground">
        Saving keeps it in {SKILL_LIBRARY_LABELS[review.library]} at this {review.source.kind === "upload" ? "content hash" : "commit"},{" "}
        {review.library === "factory" ? "disabled and for nobody" : "disabled"}.
      </p>
    </section>
  );
}
