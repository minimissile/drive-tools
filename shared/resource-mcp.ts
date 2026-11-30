export interface ResourceMcpSettings {
  enabled: boolean;
  includeShareLinks: boolean;
}

export interface ResourceMcpStatus extends ResourceMcpSettings {
  url: string | null;
  error: string | null;
}

export interface ResourceMcpContract {
  "resourceMcp.status": { args: undefined; value: ResourceMcpStatus };
  "resourceMcp.configure": {
    args: Partial<ResourceMcpSettings>;
    value: ResourceMcpStatus;
  };
  "resourceMcp.copyToken": { args: undefined; value: true };
  "resourceMcp.rotateToken": { args: undefined; value: ResourceMcpStatus };
}
