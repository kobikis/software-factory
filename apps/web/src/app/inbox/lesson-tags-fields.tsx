"use client";

import type { LessonArea, LessonAudience, LessonTags } from "@software-factory/foreman";
import { LESSON_AREAS, LESSON_AUDIENCE_LABELS, LESSON_AUDIENCES } from "@software-factory/foreman/client";
import { Label } from "@/components/ui/label";

/**
 * A Brain lesson's audience and areas as checkboxes, for the owner to change
 * before approving. Ticking "everyone" (or "all") covers the rest; ticking
 * nothing means the same.
 */
export function LessonTagsFields({ tags, onChange }: { tags: LessonTags; onChange: (tags: LessonTags) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Checkboxes
        legend="Who reads it"
        options={LESSON_AUDIENCES}
        label={(value) => LESSON_AUDIENCE_LABELS[value]}
        checked={tags.audience}
        onChange={(audience: readonly LessonAudience[]) => onChange({ ...tags, audience })}
      />
      <Checkboxes
        legend="Areas of code"
        options={LESSON_AREAS}
        label={(value) => value}
        checked={tags.areas}
        onChange={(areas: readonly LessonArea[]) => onChange({ ...tags, areas })}
      />
    </div>
  );
}

function Checkboxes<T extends string>({
  legend,
  options,
  label,
  checked,
  onChange,
}: {
  legend: string;
  options: readonly T[];
  label: (value: T) => string;
  checked: readonly T[];
  onChange: (values: readonly T[]) => void;
}) {
  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">{legend}</legend>
      {/* Rows far enough apart that each box keeps a 24px target (WCAG 2.2). */}
      <div className="flex flex-wrap gap-x-4 gap-y-2.5">
        {options.map((value) => (
          <Label key={value} className="flex-row items-center gap-1.5 font-normal text-foreground">
            <input
              className="size-4"
              type="checkbox"
              checked={checked.includes(value)}
              onChange={(event) => onChange(event.target.checked ? options.filter((option) => option === value || checked.includes(option)) : checked.filter((option) => option !== value))}
            />
            {label(value)}
          </Label>
        ))}
      </div>
    </fieldset>
  );
}
