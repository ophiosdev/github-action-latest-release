declare module "semver" {
  export interface SemVer {
    prerelease: (number | string)[]
  }

  export function compare(a: string | SemVer, b: string | SemVer): number
  export function gt(a: string | SemVer, b: string | SemVer): boolean
  export function parse(version: string): SemVer | null
}
