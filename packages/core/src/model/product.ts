import manifest from '../../../../package.json' with { type: 'json' };

/** Shared by the desktop shell, renderer and headless service. Keep filesystem identifiers locale-independent. */
export const { appId, productName, name: productSlug, homepage: projectUrl } = manifest;
export const releasesUrl = `${projectUrl}/releases`;
export const profileDatabase = `${productSlug}.db`;
