// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Lovecast Inc.
// Orca 833d887e90db420292bc6613006c615cd7e9e9a1: src/shared/terminal/input/image-paste-following-text.ts

// Separate later text from pasted image paths (pngadd → png add), matching desktop mixed-path drops.
export const IMAGE_PASTE_FOLLOWING_TEXT_SEPARATOR = ' '

export function separateImagePasteFromFollowingText(
  framedImagePaste: string,
  followedByNonImageInput: boolean
): string {
  return followedByNonImageInput
    ? `${framedImagePaste}${IMAGE_PASTE_FOLLOWING_TEXT_SEPARATOR}`
    : framedImagePaste
}

export function imagePasteWritesFollowedByText(
  framedImagePastes: readonly string[],
  followedByText: boolean
): string[] {
  return framedImagePastes.map((paste, index) =>
    separateImagePasteFromFollowingText(
      paste,
      index === framedImagePastes.length - 1 && followedByText
    )
  )
}
