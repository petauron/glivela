package main

import (
	"encoding/json"
	"errors"
	"flag"
	"io"

	"github.com/petauron/glivela/control"
)

func migrateBusinessCommand(args []string, output io.Writer) error {
	flags := flag.NewFlagSet("migrate-business-sqlite", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	source := flags.String("source", "", "stopped controller's private state directory")
	key := flags.String("storage-key", "", "independent private business key file")
	destination := flags.String("destination", "", "new private destination")
	inPlace := flags.Bool("install-in-place", false, "publish the SQLite database in the stopped source directory")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *source == "" || *key == "" || (*destination != "") == *inPlace {
		return errors.New("stopped source, retained storage key and exactly one destination mode required")
	}
	status := "migrated-to-new-directory-not-activated"
	if *inPlace {
		if err := control.InstallBusinessSQLite(*source, *key); err != nil {
			return err
		}
		status = "migrated-in-place-not-activated"
	} else if err := control.MigrateBusinessSQLite(*source, *key, *destination); err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		Status string `json:"status"`
	}{status})
}
