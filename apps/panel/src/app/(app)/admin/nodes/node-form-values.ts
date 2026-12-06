/** Werte des Node-Formulars (Anlegen und Bearbeiten). */
export interface NodeFormValues {
  id: string | null;
  name: string;
  description: string;
  locationId: string;
  public: boolean;
  fqdn: string;
  scheme: "http" | "https";
  behindProxy: boolean;
  daemonPort: number;
  sftpPort: number;
  memory: number;
  memoryOverallocate: number;
  disk: number;
  diskOverallocate: number;
  uploadSizeMb: number;
  maintenance: boolean;
}

export const NEW_NODE_DEFAULTS: Omit<NodeFormValues, "locationId"> = {
  id: null,
  name: "",
  description: "",
  public: true,
  fqdn: "",
  scheme: "https",
  behindProxy: false,
  daemonPort: 8443,
  sftpPort: 2022,
  memory: 0,
  memoryOverallocate: 0,
  disk: 0,
  diskOverallocate: 0,
  uploadSizeMb: 5120,
  maintenance: false,
};
