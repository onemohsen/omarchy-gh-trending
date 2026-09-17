// Loads a QML `.pragma library` JS file into node so its pure functions can be tested.
import { readFileSync } from "node:fs"

export function loadQmlLibrary(fileName) {
  const source = readFileSync(new URL("../" + fileName, import.meta.url), "utf8").replace(".pragma library", "")
  const names = [...source.matchAll(/^(?:function|var) (\w+)/gm)].map((m) => m[1])
  return new Function(source + "\nreturn {" + names.join(",") + "}")()
}
