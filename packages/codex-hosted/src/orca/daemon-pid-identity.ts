export function commandLineMatchesDaemon(
  commandLine: string,
  entry: string,
  marker: string
): boolean {
  return (
    marker.length > 0 && commandLine.includes(entry) && commandLine.includes(marker)
  )
}
