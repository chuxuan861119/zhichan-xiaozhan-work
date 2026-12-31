// Reviewed independently of all network data. See website/policies/README.md.
(function(root) {
  const hosts = new Set(["scippc.cn","www.bjippc.cn","www.ccippc.cn","zjippc.org.cn","www.xaippc.com"]);
  function official(value) {
    if (typeof value !== "string" || value.length >= 1500 ||
        !/^https:\/\/[a-z0-9.-]+(?:[/?#]|$)/i.test(value) || /[\s\\\u0000-\u001f]/.test(value)) return false;
    try {
      const u=new URL(value);
      return u.protocol==="https:" && !u.port && !u.username && !u.password &&
        (hosts.has(u.hostname) || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+gov\.cn$/.test(u.hostname));
    } catch {return false}
  }
  root.isTrustedPolicySource=official;
})(globalThis);
