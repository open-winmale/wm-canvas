export interface ColumnDef {
  key: string;
  label?: string;
  type?: string;
  unit?: string;
}

export interface EnvelopeMeta {
  sourceType?: string;
  operation?: string;
  mode?: string;
  fetchedAt?: string;
  dataAsOf?: string;
  units?: Record<string, string> | string;
  cached?: boolean;
  durationMs?: number;
  truncated?: boolean;
  errors?: Record<string, string>;
  next_action?: string;
  nextAction?: string;
  [key: string]: unknown;
}

export interface DataEnvelope {
  shape: 'table' | 'object' | 'scalar' | 'series';
  columns?: ColumnDef[];
  rows?: Record<string, any>[];
  value?: any;
  series?: { x: any[]; values: Record<string, any[]> } | null;
  meta: EnvelopeMeta;
}

export interface QuerySpec {
  sourceType: string;
  sourceId?: string | null;
  mode?: string;
  operation: string;
  args: Record<string, any>;
  transforms?: any[];
  cacheTtlSec?: number | null;
  market?: string | null;
}

export type BindingConfig =
  | { type: 'query'; query: QuerySpec; refreshIntervalSec?: number }
  | { type: 'static'; value: any }
  | { type: 'context'; key: string }
  | { type: 'unbound' };

export interface PortSpec {
  label?: string;
  shape?: string;
  requiredFields?: string[];
  description?: string;
}

export interface ParamSpec {
  type?: string;
  label?: string;
  default?: any;
  description?: string;
  options?: any[];
}

export interface DefaultLayout {
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}

export interface EventRule {
  on: string;
  action: 'setContext' | string;
  key?: string;
  valueFrom?: string;
}

export interface CardManifest {
  inputs?: Record<string, PortSpec>;
  paramsSchema?: Record<string, ParamSpec>;
  defaultLayout?: Partial<DefaultLayout>;
  defaultParams?: Record<string, any>;
  defaultBindings?: Record<string, BindingConfig>;
  eventRules?: EventRule[];
  [key: string]: any;
}

export interface CardDef {
  id: string;
  name: string;
  description: string;
  isTemplate: boolean;
  kind: string;
  entry: string;
  sourceHtml: string;
  manifest: CardManifest;
  params: Record<string, any>;
  bindings: Record<string, BindingConfig>;
  defaultLayout: DefaultLayout;
  revision: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface Placement {
  id: string;
  pageId: string;
  cardId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number | null;
  minH?: number | null;
  locked: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface GridConfig {
  cols: number;
  rowHeight: number;
  marginX: number;
  marginY: number;
  paddingX: number;
  paddingY: number;
}

export interface PageSummary {
  id: string;
  name: string;
  description: string;
  icon: string;
  theme: string;
  gridConfig: GridConfig;
  context: Record<string, any>;
  revision: number;
  cardCount?: number;
}

export interface PageAggregate extends PageSummary {
  placements: Placement[];
  cards: Record<string, CardDef>;
}
