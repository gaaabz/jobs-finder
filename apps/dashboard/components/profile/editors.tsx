'use client';

import type { CandidateLevel, DistilledSkill, SkillLevel, WorkMode } from '@jobs-finder/database';
import { Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { formatWorkMode } from '@/lib/format';
import {
  CANDIDATE_LEVEL_LABELS,
  CANDIDATE_LEVEL_OPTIONS,
  SKILL_LEVEL_OPTIONS,
  WORK_MODE_OPTIONS,
} from '@/lib/profile/types';
import { ChipList, NumberInput } from './fields';

export type SkillGroup = { category: string; names: string[] };

const NOT_STATED = '__none__';

export function toGroups(skills: Record<string, string[]>): SkillGroup[] {
  return Object.entries(skills).map(([category, names]) => ({ category, names }));
}

export function toRecord(groups: SkillGroup[]): Record<string, string[]> {
  const record: Record<string, string[]> = {};
  for (const { category, names } of groups) {
    const key = category.trim();
    if (key.length > 0) record[key] = [...(record[key] ?? []), ...names];
  }
  return record;
}

export function LevelSelect({
  value,
  onChange,
}: {
  value: CandidateLevel | null;
  onChange(next: CandidateLevel | null): void;
}) {
  return (
    <Select
      value={value ?? NOT_STATED}
      onValueChange={(next) => onChange(next === NOT_STATED ? null : (next as CandidateLevel))}
    >
      <SelectTrigger aria-label="Level" className="w-48">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NOT_STATED}>Not stated</SelectItem>
        {CANDIDATE_LEVEL_OPTIONS.map((level) => (
          <SelectItem key={level} value={level}>
            {CANDIDATE_LEVEL_LABELS[level]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function WorkModesToggle({
  value,
  onChange,
}: {
  value: WorkMode[];
  onChange(next: WorkMode[]): void;
}) {
  return (
    <ToggleGroup
      type="multiple"
      aria-label="Work modes"
      value={value}
      onValueChange={(next) => onChange(WORK_MODE_OPTIONS.filter((mode) => next.includes(mode)))}
    >
      {WORK_MODE_OPTIONS.map((mode) => (
        <ToggleGroupItem key={mode} value={mode}>
          {formatWorkMode(mode)}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

export function SalaryInput({
  min,
  currency,
  onChange,
}: {
  min: number | null;
  currency: string | null;
  onChange(min: number | null, currency: string | null): void;
}) {
  return (
    <div className="flex items-center gap-2">
      <Input
        aria-label="Salary currency"
        value={currency ?? ''}
        placeholder="USD"
        onChange={(event) => onChange(min, event.target.value || null)}
        className="w-20"
      />
      <NumberInput
        label="Salary floor"
        value={min}
        onChange={(next) => onChange(next, currency)}
        className="w-32"
      />
    </div>
  );
}

export function SkillGroupsEditor({
  groups,
  onChange,
}: {
  groups: SkillGroup[];
  onChange(next: SkillGroup[]): void;
}) {
  function update(index: number, patch: Partial<SkillGroup>) {
    onChange(groups.map((group, at) => (at === index ? { ...group, ...patch } : group)));
  }

  return (
    <div className="space-y-1.5">
      {groups.map((group, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the category name is what gets edited.
        <div key={index} className="space-y-1.5 rounded-md border p-2">
          <div className="flex items-center gap-1.5">
            <Input
              aria-label={`Skill category ${index + 1}`}
              value={group.category}
              placeholder="Category"
              onChange={(event) => update(index, { category: event.target.value })}
              className="h-7 font-medium"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove category ${group.category}`}
              onClick={() => onChange(groups.filter((_, at) => at !== index))}
            >
              <X aria-hidden />
            </Button>
          </div>
          <ChipList
            label={`Add a skill to ${group.category || 'this category'}`}
            value={group.names}
            onChange={(names) => update(index, { names })}
          />
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onChange([...groups, { category: '', names: [] }])}
      >
        <Plus aria-hidden />
        Add category
      </Button>
    </div>
  );
}

export function SkillDepthEditor({
  skills,
  onChange,
}: {
  skills: DistilledSkill[];
  onChange(next: DistilledSkill[]): void;
}) {
  function update(index: number, patch: Partial<DistilledSkill>) {
    onChange(skills.map((skill, at) => (at === index ? { ...skill, ...patch } : skill)));
  }

  return (
    <div className="space-y-1.5">
      {skills.map((skill, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the skill name is what gets edited.
        <div key={index} className="flex items-center gap-1.5">
          <Input
            aria-label={`Skill ${index + 1} name`}
            value={skill.name}
            placeholder="Skill"
            onChange={(event) => update(index, { name: event.target.value })}
            className="h-7 min-w-0 flex-1"
          />
          <NumberInput
            label={`Skill ${index + 1} years`}
            placeholder="Years"
            value={skill.years}
            onChange={(years) => update(index, { years })}
            className="h-7 w-20"
          />
          <Select
            value={skill.level}
            onValueChange={(level) => update(index, { level: level as SkillLevel })}
          >
            <SelectTrigger size="sm" aria-label={`Skill ${index + 1} level`} className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SKILL_LEVEL_OPTIONS.map((level) => (
                <SelectItem key={level} value={level}>
                  {level}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove skill ${skill.name}`}
            onClick={() => onChange(skills.filter((_, at) => at !== index))}
          >
            <X aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={() => onChange([...skills, { name: '', years: null, level: 'working' }])}
      >
        <Plus aria-hidden />
        Add skill
      </Button>
    </div>
  );
}
