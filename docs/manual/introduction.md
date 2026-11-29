# Introduction

<https://unlab.run> puts a rack of Linux machines and Ethernet switches in one
browser tab. You can cut a cable while a ping is running and watch what happens
to the traffic.

## The lab

Everything lives in one lab. In **Rack manager**, you can
[create Alpine or Debian machines](machines.md#machine-creation),
[change their power state](machines.md#power-states), and
[plug them into switches](networks.md#patching-a-machine-interface).
**Topology** is the wiring diagram. Open it from the lab menu to see every cable
and where it goes. Open a machine's terminal to work inside Linux. With a
[package gateway](networks.md#package-gateway), the machine can download
packages from its configured repositories through the browser.

A new lab offers to boot two machines on one switch. When both are ready, each
has an address and can ping the other. For a bigger network, add switches, cable
them together, and watch traffic cross from one port to the next.

Close the tab and come back later in the same browser profile. Your desktop
layout, wiring, and saved files are still there.

## Connections from your computer

Connect the command-line interface (CLI) on your computer when you want to copy
files to or from a machine or open its shell over SSH (Secure Shell). While the
CLI is connected, machines with a package gateway can also reach public websites
through your computer.

To give someone on another computer SSH access to one machine, share it through
[Tailcat](connecting-from-your-computer.md#ssh-through-tailcat).

## The Manual and the Exercises

For a first run, [boot two machines and send a ping](getting-started.md). Use
the [Manual's index](index-of-terms.md) to look up a control or command.

The [Exercises](../exercises/) give you questions to investigate. In
[Connect two switches](../exercises/connect-two-switches.md), you move one
machine to a second switch and watch which ports carry the ping and its reply.

## Conventions

Bold text shows the words you see on screen. Select the logo at the top left of
the desktop to open the lab menu.

Enter commands in the
[command bar](commands-and-the-command-bar.md#command-bar-keys) at the top of
the desktop or at the CLI prompt. Enter shell commands in the machine's
terminal.

The Manual uses monospace for what you type, command output, and names such as
`switch0`. Key names such as Enter appear in ordinary text.

Each command entry starts with a synopsis showing which arguments you can use.

| Notation       | How to read it                                               |
| -------------- | ------------------------------------------------------------ |
| `<machine>`    | Supply a machine name. Leave out the angle brackets.         |
| `[name]`       | A name is optional. Leave out the square brackets.           |
| `up \| down`   | Type one of the two words. Leave out the bar.                |
| `-- <command>` | Type the two hyphens, a space, and the shell command to run. |
