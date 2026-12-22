// 只有演练或正式配置显式开启时才访问动态 API。默认静态体验不变。
export const liveInteractions =
  import.meta.env.PUBLIC_PORTAL_INTERACTIONS === "1";
export const readOnlyComments =
  import.meta.env.PUBLIC_PORTAL_READ_ONLY_COMMENTS === "1";
export const liveComments = liveInteractions || readOnlyComments;
export const readOnlyFriends =
  import.meta.env.PUBLIC_PORTAL_READ_ONLY_FRIENDS === "1";
