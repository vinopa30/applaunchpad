# Runs one lane of fastlane/Fastfile with stand-ins for fastlane's own words, so that the lane's checks can
# be tested with any Ruby and no fastlane. Prints what the lane would hand to the store action.
#   ruby run-lane.rb <Fastfile> <lane> key:value ...
require 'json'

module UI
  def self.user_error!(message)
    warn(message)
    exit(1)
  end
end

class Stand
  def initialize
    @lanes = {}
  end

  def desc(_text); end

  def lane(name, &block)
    @lanes[name] = block
  end

  def upload_to_app_store(options)
    puts(JSON.generate(action: 'upload_to_app_store', options: options))
  end

  def upload_to_play_store(options)
    puts(JSON.generate(action: 'upload_to_play_store', options: options))
  end

  def run(name, given)
    @lanes.fetch(name).call(given)
  end
end

file, name, *words = ARGV
# as fastlane/command_line_handler.rb turns the words into options
given = words.map { |word| word.split(':', 2) }.map do |key, value|
  [key.to_sym, { 'true' => true, 'yes' => true, 'false' => false, 'no' => false }.fetch(value, value)]
end.to_h
stand = Stand.new
stand.instance_eval(File.read(file), file)
stand.run(name.to_sym, given)
