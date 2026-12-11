// This fork runs beside the official T3 Code install on one machine, so every name the two
// would otherwise share (home, app identity, URL scheme, service, CLI, port, releases) lives here.
export const INSTALL_IDENTITY = {
  productName: "TruCode",
  homeDirName: ".trucode",
  cliBinName: "trucode",
  appId: "com.trulyfree.trucode",
  urlScheme: "trucode",
  devUrlScheme: "trucode-dev",
  userDataDirName: "trucode",
  devUserDataDirName: "trucode-dev",
  serviceName: "trucode",
  launchdLabel: "com.trulyfree.trucode.service",
  defaultPort: 4773,
  releaseRepository: "Truly-Free-Inc/t3code",
} as const;
