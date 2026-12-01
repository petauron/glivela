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
	if flags.Parse(args) != nil || flags.NArg() != 0 || *source == "" || *key == "" || *destination == "" {
		return errors.New("stopped source, retained storage key and new destination required")
	}
	if err := control.MigrateBusinessSQLite(*source, *key, *destination); err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(struct {
		Status string `json:"status"`
	}{"migrated-to-new-directory-not-activated"})
}
