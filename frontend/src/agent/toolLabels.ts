const TOOL_LABELS: Record<string, string> = {
  search_data_interfaces: '检索数据接口',
  get_interface_contract: '查看接口契约',
  preview_data: '试取数据验证',
  get_board_state: '查看看板结构',
  get_card_source: '读取卡片源码',
  create_page: '新建看板页面',
  add_card: '新增卡片',
  update_card: '更新卡片',
  move_card: '调整卡片布局',
  remove_card: '移除卡片',
  save_as_template: '另存为模板',
  activate_skill: '加载扩展技能',
  read_skill_resource: '读取技能参考资料',
  probe_http_sample: '试取候选接口样本',
  propose_datasource: '发起数据源配置申请',
  supplement_datasource_proposal: '补充配置提案内容',
  propose_mcp_server: '发起 MCP 添加申请',
  propose_skill: '发起 Skill 导入申请',
  list_data_sources: '查询已接入数据源',
  fetch_web_page: '读取网页与接口文档',
  winmale_skill_guide: '读取赢麻了技能说明',
  winmale_run_skill: '运行赢麻了云端技能',
  winmale_discover: '赢麻了能力检索',
  winmale_xs_eval: '赢麻了 XS 计算',
};

export function toolLabel(name?: string): string {
  if (!name) return '工具调用';
  if (TOOL_LABELS[name]) return TOOL_LABELS[name];
  const m = name.match(/^mcp__(.+)__(.+)$/);
  if (m) return `MCP · ${m[1]} / ${m[2]}`;
  return name;
}
