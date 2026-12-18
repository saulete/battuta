/** Branch and remote names a user may type: no leading dash, no shell or ref syntax tricks. */
export const SAFE_REF = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
