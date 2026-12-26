import { useEffect, useState } from 'react';
import { Modal } from '../components/Modal';
import { useUi } from '../context/UiContext';
import { AgentSettingsSection } from './AgentSettingsSection';
import { SkillsSection } from './SkillsSection';
import { McpSection } from './McpSection';
import { WmshareSourceSection } from './WmshareSourceSection';
import { DataSourcesSection } from '../datasources/DataSourcesSection';
import { SettingsLayout } from './SettingsLayout';
import type { SettingsTab } from '../context/UiContext';

export function SettingsModal() {
  const { settingsOpen, closeSettings, settingsInitialTab } = useUi();
  const [tab, setTab] = useState<SettingsTab>('agent');

  useEffect(() => {
    if (settingsOpen) setTab(settingsInitialTab || 'agent');
  }, [settingsOpen, settingsInitialTab]);

  return (
    <Modal
      open={settingsOpen}
      onClose={closeSettings}
      hideHeader
      width="max-w-[1020px]"
      panelClassName="h-[760px]"
      bodyClassName="flex-1 min-h-0 overflow-hidden flex"
    >
      <SettingsLayout tab={tab} onTabChange={setTab} onClose={closeSettings}>
        {tab === 'agent' && <AgentSettingsSection active={settingsOpen && tab === 'agent'} />}
        {tab === 'skills' && <SkillsSection active={settingsOpen && tab === 'skills'} />}
        {tab === 'mcp' && <McpSection active={settingsOpen && tab === 'mcp'} />}
        {tab === 'wmshare' && <WmshareSourceSection active={settingsOpen && tab === 'wmshare'} />}
        {tab === 'datasources' && <DataSourcesSection />}
      </SettingsLayout>
    </Modal>
  );
}
