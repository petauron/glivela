import type { AppData, Mutate } from "@/host-contract";
import type { AgentView, Application, AppView, Deployment, Publication, Service, ThreeXUIControllerMigration } from "../types";
import type { Language } from "../translations";

export type InstalledAppInstance = {
  application: Application;
  controller?: Application;
  agent?: AgentView;
  siteName: string;
  app?: AppView;
  services: Service[];
  publications: Publication[];
  realityServices: Service[];
  realityPublications: Publication[];
  activeChange?: Deployment;
  deployment?: Deployment;
  locked: boolean;
};

export type InstalledAppGroup = {
  id: string;
  appKey: string;
  app?: AppView;
  controller?: InstalledAppInstance;
  convergence?: ThreeXUIControllerMigration;
  legacyControllers: InstalledAppInstance[];
  instances: InstalledAppInstance[];
};

export type AppWorkspaceProps = {
  group: InstalledAppGroup;
  data: AppData;
  language: Language;
  mutate: Mutate;
  showSite: boolean;
  active?: boolean;
  onManage: (application: Application) => void;
  onUpgrade: (application: Application) => void;
  onClients: (application: Application) => void;
  onReality: (application: Application) => void;
  managerApplication?: Application | null;
  onManagerClose?: () => void;
};
export type AppManagerProps = Pick<AppWorkspaceProps, "data" | "language" | "mutate" | "active"> & { application: Application | null; onClose: () => void };
