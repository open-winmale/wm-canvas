export interface SkillOption {
  name: string;
  description?: string;
  enabled?: boolean;
  source?: string;
}

export interface SlashTriggerMatch {
  query: string;
  start: number;
}

const SLASH_PATTERN = /(?:^|[\s\n，。、])\/([^\s/]{0,32})$/;

export function findSlashTrigger(textBeforeCaret: string): SlashTriggerMatch | null {
  const m = SLASH_PATTERN.exec(textBeforeCaret || '');
  if (!m) return null;
  const slashPos = m.index + m[0].lastIndexOf('/');
  return { query: m[1], start: slashPos };
}

export const BUILTIN_SKILL_LABELS: Record<string, string> = {
  'wm-skillhub': 'WinMale 官方投研',
  'wmcanvas-card-craft': '卡片工艺与报错修复',
  'wmshare-data-playbook': 'wmshare 数据手册',
  'dashboard-layout-sop': '看板布局编排 SOP',
  'datasource-onboarding': '数据源一键接入',
};

export function skillDisplayLabel(skill: SkillOption | string): string {
  const name = typeof skill === 'string' ? skill : skill.name;
  return BUILTIN_SKILL_LABELS[name] || name;
}

export function filterSkillsForSlash(skills: SkillOption[], query: string): SkillOption[] {
  const enabled = (skills || []).filter((s) => s.enabled !== false);
  enabled.sort((a, b) => {
    const aw = a.name === 'wm-skillhub' || a.source === 'winmale' ? 0 : 1;
    const bw = b.name === 'wm-skillhub' || b.source === 'winmale' ? 0 : 1;
    return aw - bw;
  });
  const q = (query || '').trim().toLowerCase();
  if (!q) return enabled;
  return enabled.filter((s) => {
    const label = skillDisplayLabel(s).toLowerCase();
    return s.name.toLowerCase().includes(q) || label.includes(q);
  });
}

export function createSkillChipNode(skillName: string, label: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-skill-chip', '1');
  span.setAttribute('data-skill-name', skillName);
  span.setAttribute('data-testid', 'composer-skill-chip');
  span.className = 'inline-flex items-center gap-1 mx-0.5 px-2 py-0.5 rounded-lg bg-violet-50 border border-violet-200 text-violet-700 text-[11px] font-medium align-middle leading-tight select-none';
  span.title = `已指定技能：${skillName}（发送时自动加载技能正文）`;
  span.innerHTML = '';
  const tag = document.createElement('span');
  tag.textContent = label;
  tag.className = 'max-w-[160px] truncate';
  const close = document.createElement('span');
  close.setAttribute('data-skill-remove', '1');
  close.setAttribute('role', 'button');
  close.setAttribute('aria-label', '移除技能');
  close.textContent = '×';
  close.className = 'ml-0.5 text-violet-400 hover:text-red-500 font-bold leading-none px-0.5 cursor-pointer';
  span.appendChild(tag);
  span.appendChild(close);
  return span;
}

export function insertSkillChipIntoEditor(root: HTMLElement, skillName: string, label: string, range?: Range | null): Range {
  const chipEl = createSkillChipNode(skillName, label);
  const r = range ? range.cloneRange() : document.createRange();
  if (!range) {
    r.selectNodeContents(root);
    r.collapse(false);
  }
  r.deleteContents();
  r.insertNode(chipEl);
  const space = document.createTextNode(' ');
  const after = document.createRange();
  after.setStartAfter(chipEl);
  after.collapse(true);
  after.insertNode(space);

  const next = document.createRange();
  next.setStartAfter(space);
  next.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(next);
  return next;
}

export function extractSkillNamesFromEditor(root: HTMLElement | null): string[] {
  if (!root) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  root.querySelectorAll('[data-skill-chip]').forEach((el) => {
    const name = (el.getAttribute('data-skill-name') || '').trim();
    if (name && !seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  });
  return out;
}
