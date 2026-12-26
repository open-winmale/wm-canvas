import React, { createContext, useContext, useState } from 'react';

export type SettingsTab = 'wmshare' | 'datasources' | 'agent' | 'skills' | 'mcp';

interface UiContextValue {
  settingsOpen: boolean;
  settingsInitialTab: SettingsTab;
  openSettings: (initialTab?: SettingsTab | React.SyntheticEvent) => void;
  closeSettings: () => void;
  boardFullscreen: boolean;
  setBoardFullscreen: (v: boolean) => void;
}

const UiCtx = createContext<UiContextValue>({
  settingsOpen: false,
  settingsInitialTab: 'wmshare',
  openSettings: () => {},
  closeSettings: () => {},
  boardFullscreen: false,
  setBoardFullscreen: () => {},
});

export const useUi = () => useContext(UiCtx);

export function UiProvider({ children }: { children: React.ReactNode }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('wmshare');
  const [boardFullscreen, setBoardFullscreen] = useState(false);
  return (
    <UiCtx.Provider
      value={{
        settingsOpen,
        settingsInitialTab,
        openSettings: (initialTab?: SettingsTab | React.SyntheticEvent) => {
          if (typeof initialTab === 'string') setSettingsInitialTab(initialTab);
          setSettingsOpen(true);
        },
        closeSettings: () => setSettingsOpen(false),
        boardFullscreen,
        setBoardFullscreen,
      }}
    >
      {children}
    </UiCtx.Provider>
  );
}
