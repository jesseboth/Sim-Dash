// SimDashRelay runs on the gaming PC in the background, without a window. It finds the Sim-Dash
// server and gets its settings from it (SimDashRelay.ini settings win). Jobs:
//   - acrally: sends the AC Rally shared memory to Sim-Dash over UDP (AC Rally sends no UDP telemetry)
package main

import (
	"flag"
	"log"
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	appName = "SimDashRelay"
	runKey  = `Software\Microsoft\Windows\CurrentVersion\Run`
)

func exeDir() string {
	p, err := os.Executable()
	if err != nil {
		return "."
	}
	return filepath.Dir(p)
}

func setAutostart(on bool) error {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if !on {
		if err := k.DeleteValue(appName); err != nil && err != registry.ErrNotExist {
			return err
		}
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	return k.SetStringValue(appName, `"`+exe+`"`)
}

func main() {
	debug := flag.Bool("debug", false, "write the values to the log every second, and the raw pages to .bin files once")
	autostart := flag.String("autostart", "", "on: start with Windows; off: do not start with Windows")
	flag.Parse()

	dir := exeDir()
	logFile, err := os.Create(filepath.Join(dir, appName+".log"))
	if err == nil {
		log.SetOutput(logFile)
	}

	if *autostart != "" {
		if err := setAutostart(*autostart == "on"); err != nil {
			log.Printf("autostart: %v", err)
			os.Exit(1)
		}
		log.Printf("Start with Windows: %s", *autostart)
		if *autostart != "on" {
			return
		}
	}

	// One relay at a time
	name, _ := windows.UTF16PtrFromString(`Local\` + appName)
	if _, err := windows.CreateMutex(nil, false, name); err == windows.ERROR_ALREADY_EXISTS {
		log.Print("Another SimDashRelay is running")
		return
	}

	cfg := loadConfig(filepath.Join(dir, appName+".ini"))
	log.Printf("SimDashRelay %s", version)

	st := newRelayState(cfg)
	go runACRally(st, dir, *debug)
	newServerLink(st, cfg.Server.Address, filepath.Join(dir, appName+"-server.txt")).run()
}
