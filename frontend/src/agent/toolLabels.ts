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
};

export function toolLabel(name?: string): string {
  if (!name) return '工具调用';
  return TOOL_LABELS[name] || name;
}
