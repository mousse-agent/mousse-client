# Links the mousse-net engine into the App target of ios/App/App.xcodeproj, in place: the XCFramework
# and the UniFFI Swift bindings that scripts/build-rust-ios.sh writes. The shipped project does not link
# the engine yet (docs/mousse-net-bridge-contract.md), so the engine's Swift code (MousseNetPlugin.swift,
# MousseNetKeys.swift, MousseNetPlusKey.swift, ...) is compiled only where this runs: CI's iOS job.
#
#   ruby scripts/ios-link-engine.rb ios/App/App.xcodeproj ios/App/MousseNet
require 'xcodeproj'

project_path, out = ARGV
abort 'usage: ios-link-engine.rb <App.xcodeproj> <MousseNet folder>' unless project_path && out
out = File.expand_path(out)
project = Xcodeproj::Project.open(project_path)
target = project.targets.find { |t| t.name == 'App' } or abort 'no App target'
group = project.main_group.find_subpath('MousseNet', true)

bindings = group.new_reference(File.join(out, 'Generated', 'mousse_phone_net.swift'))
target.add_file_references([bindings])
framework = group.new_reference(File.join(out, 'MoussePhoneNet.xcframework'))
target.frameworks_build_phase.add_file_reference(framework)

target.build_configurations.each do |config|
  # What the Rust static library calls in the system: certificate checks (rustls-platform-verifier).
  flags = Array(config.build_settings['OTHER_LDFLAGS'] || '$(inherited)')
  flags += ['-framework', 'Security', '-framework', 'SystemConfiguration', '-lresolv']
  config.build_settings['OTHER_LDFLAGS'] = flags
end
project.save
puts "Linked #{framework.path} and #{bindings.path} into #{target.name}"
