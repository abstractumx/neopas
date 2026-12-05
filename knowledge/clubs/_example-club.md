---
# Copy this file to <club-slug>.md (no leading underscore) and fill it in. Files starting with _ are ignored.
name: Example Club
type: club              # club | festival
city: Milano
country: IT             # ISO-2
timezone: Europe/Rome
currency: eur
address: Via Esempio 1, 20100 Milano
latitude: 45.4642      # for the world map on the site; leave both empty if unknown
longitude: 9.1900
genres: techno, house
image:                  # the venue's photo for the mini posters, a file in knowledge/clubs/images/ (jpg/png/webp, max 2 MB,
                        # about 1600 px wide). Only a photo the venue sent us or allowed us to use; empty = poster without photo
contact_email: owner@example-club.test   # where the Stripe onboarding link is sent
commission_percent: 10  # our share of each ticket
reseller_agreement: no  # yes only when a signed agreement to sell this venue's tickets exists
pass_accepted: no       # yes only if the agreement says the venue admits global-pass holders
pass_fee_percent: 60    # what we pay the venue per pass entry, as % of the event's pass ticket price
promo_cofunding_percent: 0  # coupons: points of the ticket price the venue agreed in writing to cover
                            # beyond our commission (0 = coupons come only out of our commission)
---
Free text about the venue: atmosphere, crowd, dress code, what makes it worth the night.
The copywriter uses this, so write what is true and specific.
