/**
 * Minimal declarations for bwip-js.
 *
 * The package ships ESM-style `exports` that this repo's classic Node module
 * resolution cannot follow, so only the surface we use is declared here.
 */
declare module "bwip-js" {
  export interface BwipOptions {
    bcid: string;
    text: string;
    scale?: number;
    height?: number;
    includetext?: boolean;
    textxalign?: string;
    paddingwidth?: number;
    paddingheight?: number;
    [key: string]: unknown;
  }

  export function toSVG(options: BwipOptions): string;

  const bwipjs: {
    toSVG(options: BwipOptions): string;
  };

  export default bwipjs;
}
