// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  extractSkillNamesFromEditor,
  filterSkillsForSlash,
  findSlashTrigger,
  insertSkillChipIntoEditor,
} from './skillSlashMenu';

describe('skillSlashMenu', () => {
  it('检测空格后或开头的 / 触发词，避免把路径斜杠误判为菜单', () => {
    expect(findSlashTrigger('/')).toEqual({ query: '', start: 0 });
    expect(findSlashTrigger('/wm')).toEqual({ query: 'wm', start: 0 });
    const r = findSlashTrigger('帮我看看 /card');
    expect(r).not.toBeNull();
    expect(r!.query).toBe('card');
    expect('帮我看看 /card'.slice(r!.start, r!.start + 5)).toBe('/card');

    expect(findSlashTrigger('参考路径 a/b')).toBeNull();
    expect(findSlashTrigger('/usr/local/bin')).toBeNull();
    expect(findSlashTrigger('D:\\tools')).toBeNull();
  });

  it('过滤时排除已停用技能并支持中文显示名与英文 id 匹配', () => {
    const skills = [
      { name: 'wm-skillhub', description: '官方总入口', enabled: true },
      { name: 'wmcanvas-card-craft', description: '卡片规范', enabled: true },
      { name: 'off-skill', description: '停用项', enabled: false },
    ];
    expect(filterSkillsForSlash(skills, '')).toHaveLength(2);
    expect(filterSkillsForSlash(skills, '')[0].name).toBe('wm-skillhub');
    expect(filterSkillsForSlash([{ name: 'a', enabled: true }, { name: 'wm-skillhub', enabled: true }], '')[0].name).toBe('wm-skillhub');
    expect(filterSkillsForSlash(skills, '官方').map((s) => s.name)).toEqual(['wm-skillhub']);
    expect(filterSkillsForSlash(skills, 'card').map((s) => s.name)).toEqual(['wmcanvas-card-craft']);
    expect(filterSkillsForSlash(skills, 'off')).toEqual([]);
  });

  it('插入紫色技能胶囊并去重提取名称', () => {
    const div = document.createElement('div');
    document.body.appendChild(div);
    insertSkillChipIntoEditor(div, 'wm-skillhub', 'WinMale 官方投研');
    insertSkillChipIntoEditor(div, 'wm-skillhub', 'WinMale 官方投研');
    insertSkillChipIntoEditor(div, 'wmcanvas-card-craft', '卡片工艺');
    expect(extractSkillNamesFromEditor(div)).toEqual(['wm-skillhub', 'wmcanvas-card-craft']);

    const firstRemove = div.querySelector('[data-skill-remove]') as HTMLElement;
    firstRemove.click();
    firstRemove.closest('[data-skill-chip]')?.remove();
    expect(extractSkillNamesFromEditor(div).length).toBeGreaterThanOrEqual(1);
    div.remove();
  });
});
