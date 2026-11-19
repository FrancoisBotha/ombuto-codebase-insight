package inventory

import (
	"database/sql"
	"errors"
	"time"
)

var ErrConflict = errors.New("row changed underneath us")

func ReserveStock(db *sql.DB, sku string, qty int, version int64) error {
	res, err := db.Exec(`UPDATE stock SET on_hand = on_hand - ?, version = version + 1
		WHERE sku = ? AND version = ? AND on_hand >= ?`, qty, sku, version, qty)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrConflict
	}
	return nil
}

func ReleaseExpiredHolds(db *sql.DB, now time.Time) (int64, error) {
	res, err := db.Exec(`UPDATE stock SET on_hand = on_hand + h.qty FROM holds h
		WHERE h.sku = stock.sku AND h.expires_at < ?`, now)
	if err != nil {
		return 0, err
	}
	return res.RowsAffected()
}

func ReorderPoint(dailyDemand float64, leadTimeDays float64, safety float64) int {
	return int(dailyDemand*leadTimeDays + safety + 0.5)
}
