// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Looks words up in the dictionary that comes with macOS, for scripts/refused.mjs. Prints the start of each entry after a tab.
import CoreServices
import Foundation

for word in CommandLine.arguments.dropFirst() {
    let entry = DCSCopyTextDefinition(nil, word as CFString, CFRangeMake(0, word.utf16.count))?.takeRetainedValue() as String?
    print("\(word)\t\((entry ?? "").replacingOccurrences(of: "\n", with: " ").prefix(400))")
}
